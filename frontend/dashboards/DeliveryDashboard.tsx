'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, CheckCircle2, Truck, Upload } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Button, Card, EmptyState, Input } from '@/components/ui/Primitives';
import { StatusBadge } from '@/components/parcels/StatusBadge';
import { apiRequest } from '@/services/api';
import { useAuth } from '@/hooks/useAuth';

interface AssignmentItem {
  id: string;
  parcel_id: string;
  booking_id: string | null;
  route_notes: string | null;
  status: string;
  parcel?: {
    internal_parcel_code: string;
    external_tracking_id?: string;
    description: string;
    current_status: string;
  };
  customer?: {
    full_name: string;
    flat_number: string | null;
    phone: string | null;
  };
  booking?: {
    id: string;
    status: string;
    delivery_instructions: string | null;
  };
  slot?: {
    slot_date: string;
    start_time: string;
    end_time: string;
    timezone?: string;
  };
}

export default function DeliveryDashboardPage() {
  const { token } = useAuth();
  const [assignments, setAssignments] = useState<AssignmentItem[]>([]);
  const [otpMap, setOtpMap] = useState<Record<string, string>>({});
  const [proofFileMap, setProofFileMap] = useState<Record<string, File | null>>({});
  const [uploadedParcels, setUploadedParcels] = useState<Record<string, string>>({});
  const [uploadingParcelId, setUploadingParcelId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [submittingParcelId, setSubmittingParcelId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const loadAssignments = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{ assignments: AssignmentItem[] }>('/delivery/assignments', { token });
      setAssignments(res.assignments);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load assignments');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadAssignments();
  }, [loadAssignments]);

  async function handleConfirmHandover(parcelId: string) {
    if (!token || submittingParcelId) return;
    const otp = otpMap[parcelId]?.trim();
    if (!otp || otp.length !== 6) {
      setError('Enter the 6-digit customer OTP before confirming delivery.');
      return;
    }
    setSubmittingParcelId(parcelId);
    setFeedback('');
    setError('');
    try {
      await apiRequest('/delivery/confirm', {
        method: 'POST',
        token,
        body: JSON.stringify({ parcelId, otp }),
      });
      setFeedback('OTP verified and delivery confirmed!');
      await loadAssignments();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'OTP verification failed');
    } finally {
      setSubmittingParcelId(null);
    }
  }

  async function handleUploadProof(parcelId: string) {
    if (!token || uploadingParcelId) return;
    const file = proofFileMap[parcelId];
    if (!file) {
      setError('Select an image (JPEG/PNG/WEBP) or PDF file before uploading proof.');
      return;
    }
    setUploadingParcelId(parcelId);
    setError('');
    setFeedback('');
    try {
      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected file'));
        reader.readAsDataURL(file);
      });
      const res = await apiRequest<{ proof: { storage_path: string } }>(`/delivery/${parcelId}/proof`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || 'image/jpeg',
          contentBase64,
        }),
      });
      setUploadedParcels((prev) => ({ ...prev, [parcelId]: res.proof.storage_path }));
      setFeedback('Proof of delivery uploaded securely.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Proof upload failed');
    } finally {
      setUploadingParcelId(null);
    }
  }

  return (
    <DashboardShell
      title="Delivery Staff Mobile Console"
      subtitle="View assigned flat deliveries, scheduled time windows, and complete OTP-verified handovers"
    >
      {error && (
        <div className="mb-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          {error}
        </div>
      )}
      {feedback && (
        <div className="mb-6 rounded-lg border border-cyan-200 bg-cyan-50 px-4 py-3 text-sm font-medium text-cyan-900">
          {feedback}
        </div>
      )}

      <div className="space-y-4 max-w-2xl">
        <h2 className="flex items-center gap-2 text-base font-semibold text-[#0a192f]">
          <Truck className="h-4 w-4 text-cyan-600" />
          Assigned Deliveries ({assignments.length})
        </h2>

        {loading ? (
          <Card className="p-6 text-sm text-slate-500">Loading assigned deliveries...</Card>
        ) : assignments.length === 0 ? (
          <EmptyState title="No active assignments" description="Assigned society deliveries will appear here." />
        ) : (
          assignments.map((a) => (
            <Card key={a.id} className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold text-[#0a192f]">
                      {a.parcel?.internal_parcel_code || a.parcel_id}
                    </span>
                    <StatusBadge status={a.parcel?.current_status || a.status} />
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                      Assignment: {a.status}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-slate-800">{a.parcel?.description}</p>
                  <p className="text-xs text-slate-500">
                    Resident: {a.customer?.full_name || 'Resident'} • Flat {a.customer?.flat_number || 'N/A'}
                  </p>
                  {a.slot && (
                    <p className="flex items-center gap-1.5 text-xs font-medium text-cyan-800">
                      <CalendarClock className="h-3.5 w-3.5" />
                      Scheduled Slot: {a.slot.slot_date} • {a.slot.start_time.slice(0, 5)} – {a.slot.end_time.slice(0, 5)}
                    </p>
                  )}
                  {a.booking?.delivery_instructions && (
                    <p className="text-xs text-slate-600">Instructions: {a.booking.delivery_instructions}</p>
                  )}
                  {a.route_notes && <p className="text-xs text-cyan-700">Route: {a.route_notes}</p>}
                </div>
              </div>

              {a.status !== 'completed' && (
                <div className="flex flex-col sm:flex-row gap-3 pt-2 border-t border-slate-100">
                  <div className="flex-1">
                    <Input
                      placeholder="Enter 6-digit handover OTP"
                      maxLength={6}
                      value={otpMap[a.parcel_id] || ''}
                      onChange={(e) => setOtpMap({ ...otpMap, [a.parcel_id]: e.target.value })}
                    />
                  </div>
                  <Button
                    disabled={submittingParcelId === a.parcel_id}
                    onClick={() => handleConfirmHandover(a.parcel_id)}
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {submittingParcelId === a.parcel_id ? 'Verifying...' : 'Verify OTP & Deliver'}
                  </Button>
                </div>
              )}

              <div className="pt-2 border-t border-slate-100 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">Proof of Delivery (Private Storage)</span>
                  {uploadedParcels[a.parcel_id] && (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                      Uploaded
                    </span>
                  )}
                </div>
                <div className="flex flex-col sm:flex-row gap-2 items-center">
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    className="w-full text-xs text-slate-600"
                    onChange={(e) =>
                      setProofFileMap((prev) => ({ ...prev, [a.parcel_id]: e.target.files?.[0] ?? null }))
                    }
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={uploadingParcelId === a.parcel_id}
                    onClick={() => handleUploadProof(a.parcel_id)}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {uploadingParcelId === a.parcel_id ? 'Uploading...' : 'Upload Proof'}
                  </Button>
                </div>
              </div>
            </Card>
          ))
        )}
      </div>
    </DashboardShell>
  );
}
