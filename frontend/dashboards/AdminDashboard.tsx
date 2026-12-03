'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bell, Building2, CalendarPlus, PackagePlus, QrCode, RefreshCw, Users, Warehouse } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Button, Card, Input } from '@/components/ui/Primitives';
import { StatusBadge } from '@/components/parcels/StatusBadge';
import { apiRequest } from '@/services/api';
import { useAuth } from '@/hooks/useAuth';

interface AdminDashboardData {
  metrics: {
    totalCustomers: number;
    totalSocieties: number;
    totalHubs: number;
    totalParcelsReceived: number;
    parcelsCurrentlyStored: number;
    scheduledDeliveries: number;
    completedDeliveries: number;
    failedDeliveryAttempts: number;
    pendingParcels: number;
  };
  recentParcels: Array<{
    id: string;
    internal_parcel_code: string;
    external_tracking_id: string;
    courier_name: string;
    description: string;
    current_status: string;
    qr_token: string;
  }>;
  societies: Array<{ id: string; name: string; code: string; city: string }>;
  hubs: Array<{ id: string; society_id?: string | null; name: string; code: string; capacity: number; current_occupancy: number }>;
}

interface ResidentOption {
  id: string;
  full_name: string;
  flat_number: string | null;
  society_id: string | null;
}

interface SlotItem {
  id: string;
  hub_id: string;
  society_id: string;
  slot_date: string;
  start_time: string;
  end_time: string;
  max_capacity: number;
  booked_count: number;
}

interface NotificationDeliveryItem {
  id: string;
  event_type: string;
  channel: string;
  status: 'SENT' | 'FAILED' | 'PENDING' | 'NOT_CONFIGURED';
  attempts: number;
  error_message: string | null;
  created_at: string;
}

export default function AdminDashboardPage() {
  const { user, token } = useAuth();
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [residents, setResidents] = useState<ResidentOption[]>([]);
  const [slots, setSlots] = useState<SlotItem[]>([]);
  const [deliveries, setDeliveries] = useState<NotificationDeliveryItem[]>([]);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [qrInput, setQrInput] = useState('');
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  // Parcel registration state
  const [customerId, setCustomerId] = useState('');
  const [hubId, setHubId] = useState('');
  const [externalTrackingId, setExternalTrackingId] = useState('');
  const [courierName, setCourierName] = useState('');
  const [ecommercePlatform, setEcommercePlatform] = useState('');
  const [description, setDescription] = useState('');
  const [storageLocation, setStorageLocation] = useState('');

  // Delivery slot creation state
  const [slotDate, setSlotDate] = useState('');
  const [startTime, setStartTime] = useState('10:00');
  const [endTime, setEndTime] = useState('12:00');
  const [maxCapacity, setMaxCapacity] = useState('10');

  const loadDashboard = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError('');
    try {
      const societyQuery = user?.society_id ? `?societyId=${user.society_id}` : '';
      const [dashRes, resRes, slotRes, delivRes] = await Promise.all([
        apiRequest<AdminDashboardData>('/admin/dashboard', { token }),
        apiRequest<{ residents: ResidentOption[] }>('/admin/residents', { token }),
        apiRequest<{ slots: SlotItem[] }>(`/delivery-slots${societyQuery}`, { token }),
        apiRequest<{ deliveries: NotificationDeliveryItem[] }>('/admin/notification-deliveries', { token }).catch(() => ({ deliveries: [] })),
      ]);
      setData(dashRes);
      setResidents(resRes.residents);
      setSlots(slotRes.slots);
      setDeliveries(delivRes.deliveries ?? []);
      if (!customerId && resRes.residents[0]) setCustomerId(resRes.residents[0].id);
      if (!hubId && dashRes.hubs[0]) setHubId(dashRes.hubs[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load admin dashboard');
    } finally {
      setLoading(false);
    }
  }, [token, user?.society_id, customerId, hubId]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  async function handleScanQr(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !qrInput.trim() || submitting) return;
    setSubmitting(true);
    setFeedback('');
    setError('');
    try {
      const res = await apiRequest<{ parcel: { internal_parcel_code: string; current_status: string } }>('/parcels/scan-qr', {
        method: 'POST',
        token,
        body: JSON.stringify({ qrToken: qrInput.trim() }),
      });
      setFeedback(`Scanned ${res.parcel.internal_parcel_code} — Status: ${res.parcel.current_status}`);
      setQrInput('');
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'QR scan failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRegisterParcel(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !customerId || !hubId || submitting) return;
    const selectedResident = residents.find((r) => r.id === customerId);
    const selectedHub = data?.hubs.find((h) => h.id === hubId);
    const societyId = user?.society_id || selectedResident?.society_id || selectedHub?.society_id || data?.societies[0]?.id;
    if (!societyId) {
      setError('Unable to determine target society for this parcel.');
      return;
    }

    setSubmitting(true);
    setFeedback('');
    setError('');
    try {
      const res = await apiRequest<{ parcel: { internal_parcel_code: string } }>('/parcels', {
        method: 'POST',
        token,
        body: JSON.stringify({
          externalTrackingId: externalTrackingId.trim(),
          customerId,
          societyId,
          hubId,
          courierName: courierName.trim(),
          ecommercePlatform: ecommercePlatform.trim() || undefined,
          description: description.trim(),
          storageLocation: storageLocation.trim() || undefined,
          initialStatus: 'Stored',
        }),
      });
      setFeedback(`Registered parcel ${res.parcel.internal_parcel_code} and notified resident.`);
      setExternalTrackingId('');
      setCourierName('');
      setEcommercePlatform('');
      setDescription('');
      setStorageLocation('');
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Parcel registration failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateSlot(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !hubId || !slotDate || submitting) return;
    const selectedHub = data?.hubs.find((h) => h.id === hubId);
    const societyId = user?.society_id || selectedHub?.society_id || data?.societies[0]?.id;
    if (!societyId) {
      setError('Unable to determine target society for delivery slot.');
      return;
    }

    setSubmitting(true);
    setFeedback('');
    setError('');
    try {
      await apiRequest('/delivery-slots', {
        method: 'POST',
        token,
        body: JSON.stringify({
          hubId,
          societyId,
          slotDate,
          startTime: startTime.length === 5 ? `${startTime}:00` : startTime,
          endTime: endTime.length === 5 ? `${endTime}:00` : endTime,
          maxCapacity: Number(maxCapacity),
        }),
      });
      setFeedback(`Created delivery slot on ${slotDate} (${startTime} - ${endTime}).`);
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Slot creation failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusChange(parcelId: string, status: string) {
    if (!token || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await apiRequest(`/parcels/${parcelId}/status`, {
        method: 'PATCH',
        token,
        body: JSON.stringify({ status }),
      });
      setFeedback(`Updated parcel status to ${status}`);
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRetryNotification(deliveryId: string) {
    if (!token || retryingId) return;
    setRetryingId(deliveryId);
    setError('');
    setFeedback('');
    try {
      const res = await apiRequest<{ delivery: NotificationDeliveryItem }>(`/admin/notification-deliveries/${deliveryId}/retry`, {
        method: 'POST',
        token,
      });
      setFeedback(`Notification retry completed with status: ${res.delivery.status}`);
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Notification retry failed');
    } finally {
      setRetryingId(null);
    }
  }

  const m = data?.metrics;

  return (
    <DashboardShell
      title="Operations & Hub Administration"
      subtitle="Register incoming parcels, manage two-hour delivery slots, scan QR tags, and monitor KPIs"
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

      {loading && !data && (
        <Card className="mb-6 p-5 text-sm text-slate-500">Loading hub operations data...</Card>
      )}

      {/* KPI Grid */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {[
          ['Customers', m?.totalCustomers ?? 0],
          ['Societies', m?.totalSocieties ?? 0],
          ['Parcel Hubs', m?.totalHubs ?? 0],
          ['Parcels Received', m?.totalParcelsReceived ?? 0],
          ['Currently Stored', m?.parcelsCurrentlyStored ?? 0],
          ['Scheduled', m?.scheduledDeliveries ?? 0],
          ['Completed', m?.completedDeliveries ?? 0],
          ['Failed Attempts', m?.failedDeliveryAttempts ?? 0],
          ['Pending Intake', m?.pendingParcels ?? 0],
        ].map(([label, val]) => (
          <Card key={String(label)} className="p-4">
            <p className="text-xs font-medium text-slate-500">{label}</p>
            <p className="mt-1 text-2xl font-bold text-[#0a192f]">{val}</p>
          </Card>
        ))}
      </div>

      {/* Parcel Intake & Slot Management */}
      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0a192f]">
            <PackagePlus className="h-4 w-4 text-cyan-600" />
            Register Incoming Parcel
          </h2>
          <form onSubmit={handleRegisterParcel} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">Resident / Unit</label>
              <select
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
                required
              >
                <option value="">Select resident...</option>
                {residents.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.full_name} {r.flat_number ? `(Flat ${r.flat_number})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">Parcel Hub</label>
              <select
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                value={hubId}
                onChange={(e) => setHubId(e.target.value)}
                required
              >
                <option value="">Select hub...</option>
                {data?.hubs.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} ({h.code})
                  </option>
                ))}
              </select>
            </div>
            <Input
              label="External Tracking ID"
              placeholder="e.g. AWB-902145"
              value={externalTrackingId}
              onChange={(e) => setExternalTrackingId(e.target.value)}
              required
            />
            <Input
              label="Courier Name"
              placeholder="e.g. Delhivery / BlueDart"
              value={courierName}
              onChange={(e) => setCourierName(e.target.value)}
              required
            />
            <Input
              label="E-Commerce Platform (Optional)"
              placeholder="e.g. Flipkart / Amazon / D2C"
              value={ecommercePlatform}
              onChange={(e) => setEcommercePlatform(e.target.value)}
            />
            <Input
              label="Package Description"
              placeholder="e.g. Electronics Box"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              required
            />
            <Input
              label="Storage Rack (Optional)"
              placeholder="e.g. Rack-B2"
              value={storageLocation}
              onChange={(e) => setStorageLocation(e.target.value)}
            />
            <div className="sm:col-span-2">
              <Button type="submit" size="sm" className="w-full" disabled={submitting}>
                {submitting ? 'Registering...' : 'Register Parcel at Hub'}
              </Button>
            </div>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0a192f]">
            <CalendarPlus className="h-4 w-4 text-cyan-600" />
            Delivery Slot Management ({slots.length})
          </h2>
          <form onSubmit={handleCreateSlot} className="mt-4 grid grid-cols-2 gap-3">
            <Input
              label="Slot Date"
              type="date"
              value={slotDate}
              onChange={(e) => setSlotDate(e.target.value)}
              required
            />
            <Input
              label="Max Capacity"
              type="number"
              min={1}
              max={500}
              value={maxCapacity}
              onChange={(e) => setMaxCapacity(e.target.value)}
              required
            />
            <Input
              label="Start Time"
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              required
            />
            <Input
              label="End Time"
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              required
            />
            <div className="col-span-2">
              <Button type="submit" size="sm" variant="outline" className="w-full" disabled={submitting}>
                {submitting ? 'Creating...' : 'Create Two-Hour Slot'}
              </Button>
            </div>
          </form>

          <div className="mt-4 max-h-40 space-y-2 overflow-y-auto text-xs">
            {slots.length === 0 ? (
              <p className="text-slate-500">No active delivery slots configured.</p>
            ) : (
              slots.map((s) => (
                <div key={s.id} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
                  <span className="font-medium text-slate-800">
                    {s.slot_date} • {s.start_time.slice(0, 5)} - {s.end_time.slice(0, 5)}
                  </span>
                  <span className="font-semibold text-cyan-700">
                    {s.booked_count}/{s.max_capacity} booked ({Math.max(0, s.max_capacity - s.booked_count)} left)
                  </span>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      {/* QR Scanner & Society/Hub Summary */}
      <div className="mt-8 grid gap-6 lg:grid-cols-3">
        <Card className="p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0a192f]">
            <QrCode className="h-4 w-4 text-cyan-600" />
            Hub QR Verification Scanner
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Paste an opaque <code className="bg-slate-100 px-1 rounded">pb1:...</code> QR token to verify authenticity and advance intake status.
          </p>
          <form onSubmit={handleScanQr} className="mt-4 space-y-3">
            <Input
              placeholder="pb1:<parcel-id>:<hmac>"
              value={qrInput}
              onChange={(e) => setQrInput(e.target.value)}
              required
            />
            <Button type="submit" size="sm" className="w-full" disabled={submitting}>
              Verify & Scan QR
            </Button>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0a192f]">
            <Building2 className="h-4 w-4 text-cyan-600" />
            Registered Societies
          </h2>
          <ul className="mt-3 space-y-2 text-xs">
            {data?.societies.map((s) => (
              <li key={s.id} className="flex justify-between rounded-lg bg-slate-50 px-3 py-2">
                <span className="font-semibold text-slate-800">{s.name}</span>
                <span className="text-slate-500">{s.city} ({s.code})</span>
              </li>
            ))}
          </ul>
        </Card>

        <Card className="p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0a192f]">
            <Warehouse className="h-4 w-4 text-cyan-600" />
            Active Parcel Hubs
          </h2>
          <ul className="mt-3 space-y-2 text-xs">
            {data?.hubs.map((h) => (
              <li key={h.id} className="flex justify-between rounded-lg bg-slate-50 px-3 py-2">
                <span className="font-semibold text-slate-800">{h.name}</span>
                <span className="text-slate-500">
                  {h.current_occupancy}/{h.capacity} cap
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {/* Parcel Inventory Table */}
      <Card className="mt-8 overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0a192f]">
            <Users className="h-4 w-4 text-cyan-600" />
            Live Parcel Inventory & Status Controls
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase">
              <tr>
                <th className="px-5 py-3">Parcel Code</th>
                <th className="px-5 py-3">Courier / Description</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Quick Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data?.recentParcels.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50/70">
                  <td className="px-5 py-3.5 font-semibold text-[#0a192f]">
                    {p.internal_parcel_code}
                    <div className="text-[11px] font-normal text-slate-400">{p.external_tracking_id}</div>
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="font-medium text-slate-800">{p.description}</div>
                    <div className="text-slate-500">{p.courier_name}</div>
                  </td>
                  <td className="px-5 py-3.5">
                    <StatusBadge status={p.current_status} />
                  </td>
                  <td className="px-5 py-3.5">
                    {p.current_status === 'Expected' && (
                      <Button size="sm" variant="outline" disabled={submitting} onClick={() => handleStatusChange(p.id, 'Received at hub')}>
                        Mark Received
                      </Button>
                    )}
                    {p.current_status === 'Stored' && (
                      <Button size="sm" variant="outline" disabled={submitting} onClick={() => handleStatusChange(p.id, 'Ready for delivery')}>
                        Mark Ready
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Notification Delivery Status & Failures */}
      <Card className="mt-8 overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0a192f]">
            <Bell className="h-4 w-4 text-cyan-600" />
            Notification Delivery Status & Failures ({deliveries.length})
          </h2>
        </div>
        <div className="p-5">
          {deliveries.length === 0 ? (
            <p className="text-xs text-slate-500">No notification deliveries recorded yet.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {deliveries.slice(0, 15).map((d) => (
                <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
                  <div>
                    <span className="font-semibold text-slate-800">{d.event_type}</span>{' '}
                    <span className="text-slate-500">({d.channel} • {d.attempts} attempt{d.attempts === 1 ? '' : 's'})</span>
                    {d.error_message && <p className="text-[11px] text-red-600">{d.error_message}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        d.status === 'SENT'
                          ? 'bg-emerald-50 text-emerald-700'
                          : d.status === 'FAILED'
                            ? 'bg-red-50 text-red-700'
                            : 'bg-amber-50 text-amber-700'
                      }`}
                    >
                      {d.status}
                    </span>
                    {(d.status === 'FAILED' || d.status === 'NOT_CONFIGURED') && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={retryingId === d.id}
                        onClick={() => handleRetryNotification(d.id)}
                      >
                        <RefreshCw className="h-3 w-3" />
                        {retryingId === d.id ? 'Retrying...' : 'Retry'}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>
    </DashboardShell>
  );
}
