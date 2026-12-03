import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { env } from '../config/env';
import { getSupabaseAdmin } from '../config/supabase';
import { repo } from '../db/repository';
import { AppError } from '../middleware/errorHandler';
import { AuthTokenPayload, ParcelProof } from '../types';

const ALLOWED_MIME_EXT: Record<ParcelProof['mime_type'], string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

const MAX_POD_BYTES = 5 * 1024 * 1024; // 5 MB

function matchesMagicBytes(buf: Buffer, mimeType: ParcelProof['mime_type']): boolean {
  if (mimeType === 'image/jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (mimeType === 'image/webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (mimeType === 'application/pdf') {
    return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  return false;
}

async function assertDriverAssignedOrCompleted(parcelId: string, actor: AuthTokenPayload): Promise<void> {
  if (env.storageDriver === 'supabase') {
    const { data, error } = await getSupabaseAdmin()
      .from('delivery_assignments')
      .select('id, delivery_personnel!inner(profile_id)')
      .eq('parcel_id', parcelId)
      .eq('delivery_personnel.profile_id', actor.sub)
      .in('status', ['assigned', 'in_progress', 'completed'])
      .limit(1);
    if (error || !data || data.length === 0) {
      throw new AppError(403, 'You are not assigned to this parcel delivery', 'FORBIDDEN_ASSIGNMENT');
    }
    return;
  }

  const personnel = repo.memory.personnel.find((p) => p.profile_id === actor.sub);
  const assigned =
    personnel &&
    repo.memory.assignments.some(
      (a) =>
        a.parcel_id === parcelId &&
        a.personnel_id === personnel.id &&
        (a.status === 'assigned' || a.status === 'in_progress' || a.status === 'completed')
    );
  if (!assigned) {
    throw new AppError(403, 'You are not assigned to this parcel delivery', 'FORBIDDEN_ASSIGNMENT');
  }
}

export async function uploadParcelProof(input: {
  parcelId: string;
  fileName: string;
  mimeType: string;
  contentBase64: string;
  notes?: string;
  actor: AuthTokenPayload;
}): Promise<{ proof: ParcelProof }> {
  const parcel = await repo.findParcelById(input.parcelId);
  if (!parcel) {
    throw new AppError(404, 'Parcel not found', 'NOT_FOUND');
  }

  // Enforce strict role, society, and assignment authorization
  if (input.actor.role === 'delivery_personnel') {
    await assertDriverAssignedOrCompleted(parcel.id, input.actor);
  } else if (input.actor.role === 'society_admin' || input.actor.role === 'hub_manager') {
    if (!input.actor.societyId || parcel.society_id !== input.actor.societyId) {
      throw new AppError(403, 'Cannot upload proof for a parcel in another society', 'FORBIDDEN');
    }
  } else if (input.actor.role !== 'super_admin') {
    throw new AppError(403, 'Insufficient permissions to upload proof of delivery', 'FORBIDDEN');
  }

  const ext = ALLOWED_MIME_EXT[input.mimeType as ParcelProof['mime_type']];
  if (!ext) {
    throw new AppError(400, 'Unsupported proof file MIME type. Allowed: JPEG, PNG, WEBP, PDF', 'INVALID_FILE_TYPE');
  }

  const cleanBase64 = input.contentBase64.replace(/^data:[^;]+;base64,/, '').trim();
  const buffer = Buffer.from(cleanBase64, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_POD_BYTES) {
    throw new AppError(400, 'Proof file size must be between 1 byte and 5 MB', 'INVALID_FILE_SIZE');
  }
  if (!matchesMagicBytes(buffer, input.mimeType as ParcelProof['mime_type'])) {
    throw new AppError(400, 'File content signature does not match declared MIME type', 'INVALID_FILE_SIGNATURE');
  }

  // Unique, non-guessable storage path matching 0004 RLS format: parcels/<parcel_uuid>/<filename>
  const storagePath = `parcels/${parcel.id}/${uuidv4()}.${ext}`;

  if (env.storageDriver === 'supabase') {
    const { error } = await getSupabaseAdmin().storage
      .from('parcel-proofs')
      .upload(storagePath, buffer, {
        contentType: input.mimeType,
        upsert: false,
      });
    if (error) {
      throw new AppError(502, `Storage upload failed: ${error.message}`, 'STORAGE_UPLOAD_FAILED');
    }
  }

  const proof = await repo.createParcelProof({
    parcel_id: parcel.id,
    society_id: parcel.society_id,
    uploaded_by: input.actor.sub,
    storage_bucket: 'parcel-proofs',
    storage_path: storagePath,
    mime_type: input.mimeType as ParcelProof['mime_type'],
    file_size_bytes: buffer.length,
    notes: input.notes ?? null,
  });

  await repo.addAuditLog({
    actor_id: input.actor.sub,
    actor_role: input.actor.role,
    action: 'POD_UPLOADED',
    entity_type: 'parcel_proof',
    entity_id: proof.id,
    ip_address: null,
    details: {
      parcelId: parcel.id,
      storagePath,
      mimeType: input.mimeType,
      fileSizeBytes: buffer.length,
    },
  });

  return { proof };
}

export async function getParcelProofSignedUrl(input: {
  parcelId: string;
  actor: AuthTokenPayload;
}): Promise<{ signedUrl: string; expiresInSeconds: number; expiresAt: string; proof: ParcelProof }> {
  const parcel = await repo.findParcelById(input.parcelId);
  if (!parcel) {
    throw new AppError(404, 'Parcel not found', 'NOT_FOUND');
  }

  if (input.actor.role === 'customer') {
    if (parcel.customer_id !== input.actor.sub) {
      throw new AppError(403, 'You can only view proof for your own parcels', 'FORBIDDEN');
    }
  } else if (input.actor.role === 'delivery_personnel') {
    await assertDriverAssignedOrCompleted(parcel.id, input.actor);
  } else if (input.actor.role === 'society_admin' || input.actor.role === 'hub_manager') {
    if (!input.actor.societyId || parcel.society_id !== input.actor.societyId) {
      throw new AppError(403, 'Cannot access proof for a parcel in another society', 'FORBIDDEN');
    }
  } else if (input.actor.role !== 'super_admin') {
    throw new AppError(403, 'Insufficient permissions to access proof of delivery', 'FORBIDDEN');
  }

  const proof = await repo.findLatestParcelProof(parcel.id);
  if (!proof) {
    throw new AppError(404, 'No proof of delivery uploaded for this parcel', 'POD_NOT_FOUND');
  }

  const expiresInSeconds = env.podSignedUrlTtlSeconds;
  const expiresAtEpoch = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const expiresAt = new Date(expiresAtEpoch * 1000).toISOString();

  let signedUrl = '';
  if (env.storageDriver === 'supabase') {
    const { data, error } = await getSupabaseAdmin().storage
      .from('parcel-proofs')
      .createSignedUrl(proof.storage_path, expiresInSeconds);
    if (error || !data?.signedUrl) {
      throw new AppError(502, `Failed to issue signed proof URL: ${error?.message ?? 'unknown'}`, 'STORAGE_SIGN_FAILED');
    }
    signedUrl = data.signedUrl;
  } else {
    const sig = crypto
      .createHmac('sha256', env.qrHmacSecret)
      .update(`${proof.storage_path}:${expiresAtEpoch}`)
      .digest('hex');
    signedUrl = `/storage/v1/object/sign/${proof.storage_bucket}/${proof.storage_path}?token=${sig}&exp=${expiresAtEpoch}`;
  }

  await repo.addAuditLog({
    actor_id: input.actor.sub,
    actor_role: input.actor.role,
    action: 'POD_SIGNED_URL_ISSUED',
    entity_type: 'parcel_proof',
    entity_id: proof.id,
    ip_address: null,
    details: {
      parcelId: parcel.id,
      expiresInSeconds,
    },
  });

  return {
    signedUrl,
    expiresInSeconds,
    expiresAt,
    proof,
  };
}
