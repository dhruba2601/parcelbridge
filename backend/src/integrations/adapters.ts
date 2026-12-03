import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { ParcelStatus } from '../types';

export interface CanonicalParcelIntake {
  platform: string;
  externalTrackingId: string;
  externalOrderId?: string;
  courierName: string;
  customerId: string;
  societyId: string;
  hubId: string;
  description: string;
  weightKg?: number;
  storageLocation?: string;
  initialStatus: ParcelStatus;
  adapterMode: 'SIMULATED_MOCK';
}

export interface PlatformAdapter {
  platformCode: string;
  displayName: string;
  isSimulated: true;
  label: string;
  normalizeIntake(payload: unknown): CanonicalParcelIntake;
}

const uuidField = z.string().uuid();

const flipkartSchema = z.object({
  trackingNumber: z.string().min(3).max(80),
  orderId: z.string().min(2).max(80).optional(),
  itemTitle: z.string().min(2).max(300),
  customerId: uuidField,
  societyId: uuidField,
  hubId: uuidField,
  courierName: z.string().min(2).max(80).default('Ekart (Simulated)'),
  weightGrams: z.number().positive().max(500000).optional(),
  storageLocation: z.string().max(60).optional(),
});

const amazonSchema = z.object({
  amznTrackingId: z.string().min(3).max(80),
  orderRef: z.string().min(2).max(80).optional(),
  asinTitle: z.string().min(2).max(300),
  recipientProfileId: uuidField,
  societyId: uuidField,
  hubId: uuidField,
  courierName: z.string().min(2).max(80).default('ATS (Simulated)'),
  weightKg: z.number().positive().max(500).optional(),
});

const meeshoSchema = z.object({
  awb: z.string().min(3).max(80),
  subOrderId: z.string().min(2).max(80).optional(),
  productName: z.string().min(2).max(300),
  customerId: uuidField,
  societyId: uuidField,
  hubId: uuidField,
  courierName: z.string().min(2).max(80).default('Valmo (Simulated)'),
  weightKg: z.number().positive().max(500).optional(),
});

const myntraSchema = z.object({
  packetId: z.string().min(3).max(80),
  orderId: z.string().min(2).max(80).optional(),
  styleName: z.string().min(2).max(300),
  customerId: uuidField,
  societyId: uuidField,
  hubId: uuidField,
  courierName: z.string().min(2).max(80).default('Myntra Logistics (Simulated)'),
});

const genericSchema = z.object({
  externalTrackingId: z.string().min(3).max(80),
  externalOrderId: z.string().min(2).max(80).optional(),
  courierName: z.string().min(2).max(80),
  description: z.string().min(2).max(300),
  customerId: uuidField,
  societyId: uuidField,
  hubId: uuidField,
  weightKg: z.number().positive().max(500).optional(),
  storageLocation: z.string().max(60).optional(),
  initialStatus: z.enum(['Expected', 'Received at hub']).default('Expected'),
});

function parseOrThrow<S extends z.ZodTypeAny>(schema: S, payload: unknown, platform: string): z.output<S> {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new AppError(
      400,
      `Invalid ${platform} adapter payload: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
      'INVALID_ADAPTER_PAYLOAD'
    );
  }
  return parsed.data;
}

/**
 * SIMULATED / MOCK ADAPTER — Not connected to official Flipkart APIs.
 */
export const FlipkartAdapter: PlatformAdapter = {
  platformCode: 'flipkart',
  displayName: 'Flipkart (SIMULATED / MOCK)',
  isSimulated: true,
  label: 'SIMULATED / MOCK',
  normalizeIntake(payload: unknown): CanonicalParcelIntake {
    const d = parseOrThrow(flipkartSchema, payload, 'flipkart');
    return {
      platform: 'flipkart',
      externalTrackingId: d.trackingNumber,
      externalOrderId: d.orderId,
      courierName: d.courierName,
      customerId: d.customerId,
      societyId: d.societyId,
      hubId: d.hubId,
      description: d.itemTitle,
      weightKg: d.weightGrams ? Number((d.weightGrams / 1000).toFixed(2)) : undefined,
      storageLocation: d.storageLocation,
      initialStatus: 'Expected',
      adapterMode: 'SIMULATED_MOCK',
    };
  },
};

/**
 * SIMULATED / MOCK ADAPTER — Not connected to official Amazon APIs.
 */
export const AmazonAdapter: PlatformAdapter = {
  platformCode: 'amazon',
  displayName: 'Amazon (SIMULATED / MOCK)',
  isSimulated: true,
  label: 'SIMULATED / MOCK',
  normalizeIntake(payload: unknown): CanonicalParcelIntake {
    const d = parseOrThrow(amazonSchema, payload, 'amazon');
    return {
      platform: 'amazon',
      externalTrackingId: d.amznTrackingId,
      externalOrderId: d.orderRef,
      courierName: d.courierName,
      customerId: d.recipientProfileId,
      societyId: d.societyId,
      hubId: d.hubId,
      description: d.asinTitle,
      weightKg: d.weightKg,
      initialStatus: 'Expected',
      adapterMode: 'SIMULATED_MOCK',
    };
  },
};

/**
 * SIMULATED / MOCK ADAPTER — Not connected to official Meesho APIs.
 */
export const MeeshoAdapter: PlatformAdapter = {
  platformCode: 'meesho',
  displayName: 'Meesho (SIMULATED / MOCK)',
  isSimulated: true,
  label: 'SIMULATED / MOCK',
  normalizeIntake(payload: unknown): CanonicalParcelIntake {
    const d = parseOrThrow(meeshoSchema, payload, 'meesho');
    return {
      platform: 'meesho',
      externalTrackingId: d.awb,
      externalOrderId: d.subOrderId,
      courierName: d.courierName,
      customerId: d.customerId,
      societyId: d.societyId,
      hubId: d.hubId,
      description: d.productName,
      weightKg: d.weightKg,
      initialStatus: 'Expected',
      adapterMode: 'SIMULATED_MOCK',
    };
  },
};

/**
 * SIMULATED / MOCK ADAPTER — Not connected to official Myntra APIs.
 */
export const MyntraAdapter: PlatformAdapter = {
  platformCode: 'myntra',
  displayName: 'Myntra (SIMULATED / MOCK)',
  isSimulated: true,
  label: 'SIMULATED / MOCK',
  normalizeIntake(payload: unknown): CanonicalParcelIntake {
    const d = parseOrThrow(myntraSchema, payload, 'myntra');
    return {
      platform: 'myntra',
      externalTrackingId: d.packetId,
      externalOrderId: d.orderId,
      courierName: d.courierName,
      customerId: d.customerId,
      societyId: d.societyId,
      hubId: d.hubId,
      description: d.styleName,
      initialStatus: 'Expected',
      adapterMode: 'SIMULATED_MOCK',
    };
  },
};

/**
 * SIMULATED / MOCK ADAPTER — Platform-independent generic courier/D2C intake adapter.
 */
export const GenericCourierAdapter: PlatformAdapter = {
  platformCode: 'generic',
  displayName: 'Generic Courier / D2C (SIMULATED / MOCK)',
  isSimulated: true,
  label: 'SIMULATED / MOCK',
  normalizeIntake(payload: unknown): CanonicalParcelIntake {
    const d = parseOrThrow(genericSchema, payload, 'generic');
    return {
      platform: 'generic',
      externalTrackingId: d.externalTrackingId,
      externalOrderId: d.externalOrderId,
      courierName: d.courierName,
      customerId: d.customerId,
      societyId: d.societyId,
      hubId: d.hubId,
      description: d.description,
      weightKg: d.weightKg,
      storageLocation: d.storageLocation,
      initialStatus: d.initialStatus,
      adapterMode: 'SIMULATED_MOCK',
    };
  },
};

const ADAPTER_REGISTRY: Record<string, PlatformAdapter> = {
  flipkart: FlipkartAdapter,
  amazon: AmazonAdapter,
  meesho: MeeshoAdapter,
  myntra: MyntraAdapter,
  generic: GenericCourierAdapter,
};

export function resolvePlatformAdapter(platformCode: string): PlatformAdapter {
  const key = platformCode.trim().toLowerCase();
  const adapter = ADAPTER_REGISTRY[key];
  if (!adapter) {
    throw new AppError(400, `Unsupported integration platform: ${platformCode}`, 'UNSUPPORTED_PLATFORM');
  }
  return adapter;
}

export function listSupportedPlatforms() {
  return Object.values(ADAPTER_REGISTRY).map((a) => ({
    platformCode: a.platformCode,
    displayName: a.displayName,
    isSimulated: a.isSimulated,
    label: a.label,
  }));
}
