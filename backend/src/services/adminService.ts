import { env } from '../config/env';
import { getSupabaseAdmin } from '../config/supabase';
import { repo } from '../db/repository';
import { AuthTokenPayload } from '../types';

export async function getAdminDashboardMetrics(actor?: AuthTokenPayload) {
  const societyScope =
    actor && (actor.role === 'society_admin' || actor.role === 'hub_manager') ? actor.societyId : null;

  const [profiles, allSocieties, allHubs, allParcels, allBookings, partners] = await Promise.all([
    repo.listProfiles(),
    repo.listSocieties(),
    repo.listHubs(),
    repo.listParcels(societyScope ? { societyId: societyScope } : undefined),
    repo.listBookings(),
    env.storageDriver === 'supabase'
      ? getSupabaseAdmin().from('business_partners').select('*').then((r) => r.data ?? [])
      : Promise.resolve(repo.memory.partners),
  ]);

  const societies = societyScope ? allSocieties.filter((s) => s.id === societyScope) : allSocieties;
  const hubs = societyScope ? allHubs.filter((h) => h.society_id === societyScope) : allHubs;
  const parcelIds = new Set(allParcels.map((p) => p.id));
  const bookings = societyScope ? allBookings.filter((b) => parcelIds.has(b.parcel_id)) : allBookings;
  const customers = profiles.filter(
    (p) => p.role_code === 'customer' && (!societyScope || p.society_id === societyScope)
  );
  const parcels = allParcels;
  const storedCount = parcels.filter((p) => ['Stored', 'Ready for delivery'].includes(p.current_status)).length;
  const scheduledCount = parcels.filter((p) => p.current_status === 'Delivery scheduled').length;
  const completedCount = parcels.filter((p) => p.current_status === 'Delivered').length;
  const failedAttempts = parcels.filter((p) => p.current_status === 'Delivery attempted').length;
  const pendingCount = parcels.filter((p) =>
    ['Expected', 'Received at hub', 'Scanned', 'Verified'].includes(p.current_status)
  ).length;

  return {
    metrics: {
      totalCustomers: customers.length,
      totalSocieties: societies.length,
      totalHubs: hubs.length,
      totalParcelsReceived: parcels.length,
      parcelsCurrentlyStored: storedCount,
      scheduledDeliveries: scheduledCount,
      completedDeliveries: completedCount,
      failedDeliveryAttempts: failedAttempts,
      pendingParcels: pendingCount,
      activeBookings: bookings.filter((b) => b.status === 'confirmed').length,
      partnerEnquiries: partners.length,
    },
    recentParcels: parcels.slice(0, 10),
    societies,
    hubs,
  };
}
