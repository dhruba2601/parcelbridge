'use client';

import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Bell, CalendarClock, HelpCircle, Package, RotateCcw, XCircle } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Button, Card, EmptyState, Input } from '@/components/ui/Primitives';
import { StatusBadge } from '@/components/parcels/StatusBadge';
import { apiRequest } from '@/services/api';
import { useAuth } from '@/hooks/useAuth';

interface Parcel {
  id: string;
  internal_parcel_code: string;
  external_tracking_id: string;
  courier_name: string;
  ecommerce_platform?: string | null;
  description: string;
  storage_location: string | null;
  qr_token: string;
  current_status: string;
  society_id: string;
}

interface Slot {
  id: string;
  slot_date: string;
  start_time: string;
  end_time: string;
  timezone?: string;
  max_capacity: number;
  booked_count: number;
}

interface Booking {
  id: string;
  parcel_id: string;
  slot_id: string;
  status: string;
  delivery_instructions: string | null;
  reschedule_count: number;
}

interface NotificationItem {
  id: string;
  title: string;
  message: string;
  created_at: string;
}

interface NotificationDeliveryItem {
  id: string;
  event_type: string;
  channel: string;
  status: 'SENT' | 'FAILED' | 'PENDING' | 'NOT_CONFIGURED';
  error_message: string | null;
  created_at: string;
}

export default function CustomerDashboardPage() {
  const { user, token } = useAuth();
  const [parcels, setParcels] = useState<Parcel[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [deliveries, setDeliveries] = useState<NotificationDeliveryItem[]>([]);
  const [proofUrlInfo, setProofUrlInfo] = useState<{ parcelCode: string; signedUrl: string; expiresAt: string } | null>(null);
  const [selectedParcel, setSelectedParcel] = useState<Parcel | null>(null);
  const [selectedSlotId, setSelectedSlotId] = useState('');
  const [instructions, setInstructions] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancellingBookingId, setCancellingBookingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  // Support ticket state
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketDesc, setTicketDesc] = useState('');

  // Return request state
  const [returnParcelId, setReturnParcelId] = useState('');
  const [returnReason, setReturnReason] = useState('');

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError('');
    try {
      const [pRes, sRes, bRes, nRes, dRes] = await Promise.all([
        apiRequest<{ parcels: Parcel[] }>('/parcels', { token }),
        apiRequest<{ slots: Slot[] }>(`/delivery-slots${user?.society_id ? `?societyId=${user.society_id}` : ''}`, { token }),
        apiRequest<{ bookings: Booking[] }>('/delivery-bookings', { token }),
        apiRequest<{ notifications: NotificationItem[] }>('/customer/notifications', { token }),
        apiRequest<{ deliveries: NotificationDeliveryItem[] }>('/customer/notification-deliveries', { token }).catch(() => ({ deliveries: [] })),
      ]);
      setParcels(pRes.parcels);
      setSlots(sRes.slots);
      setBookings(bRes.bookings);
      setNotifications(nRes.notifications);
      setDeliveries(dRes.deliveries ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard data');
    } finally {
      setLoading(false);
    }
  }, [token, user?.society_id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const activeBookingByParcel = new Map(
    bookings.filter((b) => b.status === 'confirmed').map((b) => [b.parcel_id, b])
  );
  const slotById = new Map(slots.map((s) => [s.id, s]));

  async function handleBookOrRescheduleSlot(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedParcel || !selectedSlotId || !token || submitting) return;
    setSubmitting(true);
    setFeedback('');
    setError('');
    try {
      const existingBooking = activeBookingByParcel.get(selectedParcel.id);
      if (existingBooking) {
        await apiRequest(`/delivery-bookings/${existingBooking.id}`, {
          method: 'PATCH',
          token,
          body: JSON.stringify({
            slotId: selectedSlotId,
            deliveryInstructions: instructions || undefined,
          }),
        });
        setFeedback(`Delivery slot rescheduled for ${selectedParcel.internal_parcel_code}.`);
      } else {
        await apiRequest('/delivery-bookings', {
          method: 'POST',
          token,
          body: JSON.stringify({
            parcelId: selectedParcel.id,
            slotId: selectedSlotId,
            deliveryInstructions: instructions || undefined,
          }),
        });
        setFeedback(`Delivery slot reserved for ${selectedParcel.internal_parcel_code}.`);
      }
      setSelectedParcel(null);
      setSelectedSlotId('');
      setInstructions('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save delivery slot');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelBooking(bookingId: string, parcelCode: string) {
    if (!token || cancellingBookingId) return;
    setCancellingBookingId(bookingId);
    setFeedback('');
    setError('');
    try {
      await apiRequest(`/delivery-bookings/${bookingId}`, {
        method: 'DELETE',
        token,
      });
      setFeedback(`Delivery booking cancelled for ${parcelCode}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel booking');
    } finally {
      setCancellingBookingId(null);
    }
  }

  async function handleViewProof(parcelId: string, parcelCode: string) {
    if (!token || submitting) return;
    setError('');
    try {
      const res = await apiRequest<{ signedUrl: string; expiresAt: string }>(`/delivery/${parcelId}/proof-url`, { token });
      setProofUrlInfo({ parcelCode, signedUrl: res.signedUrl, expiresAt: res.expiresAt });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No proof of delivery available yet');
    }
  }

  async function handleReturnSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !returnParcelId || submitting) return;
    setSubmitting(true);
    setError('');
    setFeedback('');
    try {
      await apiRequest('/customer/returns', {
        method: 'POST',
        token,
        body: JSON.stringify({ parcelId: returnParcelId, reason: returnReason }),
      });
      setFeedback('Return pickup request submitted.');
      setReturnReason('');
      setReturnParcelId('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Return request failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTicketSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token || submitting) return;
    setSubmitting(true);
    setError('');
    setFeedback('');
    try {
      await apiRequest('/customer/support-tickets', {
        method: 'POST',
        token,
        body: JSON.stringify({ subject: ticketSubject, description: ticketDesc }),
      });
      setFeedback('Support ticket submitted. Our operations desk will respond shortly.');
      setTicketSubject('');
      setTicketDesc('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ticket submission failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <DashboardShell
      title="Resident Parcel Dashboard"
      subtitle={`Flat ${user?.flat_number || 'Not set'} • Manage incoming parcels, schedule doorstep slots, and view OTP alerts`}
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

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Parcels & Bookings List */}
        <div className="lg:col-span-2 space-y-4">
          <h2 className="flex items-center gap-2 text-base font-semibold text-[#0a192f]">
            <Package className="h-4 w-4 text-cyan-600" />
            Your Parcels ({parcels.length})
          </h2>

          {loading ? (
            <Card className="p-6 text-sm text-slate-500">Loading your parcels and delivery slots...</Card>
          ) : parcels.length === 0 ? (
            <EmptyState title="No parcels yet" description="Incoming packages addressed to your flat will appear here automatically." />
          ) : (
            parcels.map((p) => {
              const booking = activeBookingByParcel.get(p.id);
              const bookedSlot = booking ? slotById.get(booking.slot_id) : undefined;
              const canSchedule = ['Stored', 'Ready for delivery', 'Delivery attempted', 'Delivery scheduled'].includes(p.current_status);

              return (
                <Card key={p.id} className="p-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <span className="text-sm font-bold text-[#0a192f]">{p.internal_parcel_code}</span>
                        <StatusBadge status={p.current_status} />
                        {booking && (
                          <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                            Booking: {booking.status}
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-medium text-slate-800">{p.description}</p>
                      <p className="text-xs text-slate-500">
                        {p.courier_name}
                        {p.ecommerce_platform ? ` (${p.ecommerce_platform})` : ''} • Tracking: {p.external_tracking_id}
                        {p.storage_location ? ` • Rack: ${p.storage_location}` : ''}
                      </p>
                      {booking && bookedSlot && (
                        <p className="text-xs font-medium text-cyan-800">
                          Scheduled Window: {bookedSlot.slot_date} • {bookedSlot.start_time.slice(0, 5)} – {bookedSlot.end_time.slice(0, 5)}
                          {booking.delivery_instructions ? ` • Note: ${booking.delivery_instructions}` : ''}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-3 flex-wrap">
                      <div className="rounded-lg border border-slate-200 bg-white p-1.5" title="Opaque QR (Zero PII)">
                        <QRCodeSVG value={p.qr_token} size={56} />
                      </div>
                      {canSchedule && (
                        <Button
                          size="sm"
                          disabled={submitting}
                          onClick={() => {
                            setSelectedParcel(p);
                            const firstAvailable = slots.find((s) => s.booked_count < s.max_capacity);
                            setSelectedSlotId(booking?.slot_id || firstAvailable?.id || slots[0]?.id || '');
                            setInstructions(booking?.delivery_instructions || '');
                          }}
                        >
                          <CalendarClock className="h-3.5 w-3.5" />
                          {booking ? 'Reschedule' : 'Schedule Slot'}
                        </Button>
                      )}
                      {booking && p.current_status === 'Delivery scheduled' && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={cancellingBookingId === booking.id}
                          onClick={() => handleCancelBooking(booking.id, p.internal_parcel_code)}
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          {cancellingBookingId === booking.id ? 'Cancelling...' : 'Cancel Booking'}
                        </Button>
                      )}
                      {p.current_status === 'Delivered' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleViewProof(p.id, p.internal_parcel_code)}
                        >
                          View Proof
                        </Button>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })
          )}

          {/* Slot Scheduling / Rescheduling Panel */}
          {selectedParcel && (
            <Card className="border-cyan-300 bg-cyan-50/40 p-6">
              <h3 className="text-base font-bold text-[#0a192f]">
                {activeBookingByParcel.has(selectedParcel.id)
                  ? `Reschedule Delivery Window for ${selectedParcel.internal_parcel_code}`
                  : `Reserve Delivery Window for ${selectedParcel.internal_parcel_code}`}
              </h3>
              {slots.length === 0 ? (
                <p className="mt-3 text-sm text-slate-600">No active delivery slots are currently available for your society.</p>
              ) : (
                <form onSubmit={handleBookOrRescheduleSlot} className="mt-4 space-y-4">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold uppercase text-slate-600">Available Two-Hour Slots</label>
                    <select
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                      value={selectedSlotId}
                      onChange={(e) => setSelectedSlotId(e.target.value)}
                      required
                    >
                      {slots.map((s) => {
                        const remaining = Math.max(0, s.max_capacity - s.booked_count);
                        const isCurrentSlot = activeBookingByParcel.get(selectedParcel.id)?.slot_id === s.id;
                        return (
                          <option key={s.id} value={s.id} disabled={remaining === 0 && !isCurrentSlot}>
                            {s.slot_date} | {s.start_time.slice(0, 5)} - {s.end_time.slice(0, 5)} ({remaining} spots left)
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <Input
                    label="Doorstep Instructions (Optional)"
                    placeholder="e.g. Ring bell once"
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                  />
                  <div className="flex gap-3">
                    <Button type="submit" disabled={submitting}>
                      {submitting
                        ? 'Saving...'
                        : activeBookingByParcel.has(selectedParcel.id)
                          ? 'Update Slot'
                          : 'Confirm Slot'}
                    </Button>
                    <Button type="button" variant="outline" disabled={submitting} onClick={() => setSelectedParcel(null)}>
                      Close
                    </Button>
                  </div>
                </form>
              )}
            </Card>
          )}
        </div>

        {/* Right Sidebar: Notifications, Return Pickup, Support */}
        <div className="space-y-6">
          <Card className="p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[#0a192f]">
              <Bell className="h-4 w-4 text-cyan-600" />
              Notifications & OTP Alerts
            </h3>
            <div className="mt-3 space-y-3 max-h-64 overflow-y-auto">
              {notifications.length === 0 ? (
                <p className="text-xs text-slate-500">No new notifications.</p>
              ) : (
                notifications.map((n) => (
                  <div key={n.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                    <p className="text-xs font-semibold text-slate-900">{n.title}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{n.message}</p>
                  </div>
                ))
              )}
            </div>
            {deliveries.length > 0 && (
              <div className="mt-3 pt-3 border-t border-slate-100 space-y-1.5">
                <p className="text-[11px] font-semibold uppercase text-slate-500">Channel Delivery Status</p>
                {deliveries.slice(0, 5).map((d) => (
                  <div key={d.id} className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-600">{d.event_type} ({d.channel})</span>
                    <span
                      className={`font-semibold ${
                        d.status === 'SENT'
                          ? 'text-emerald-700'
                          : d.status === 'FAILED'
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {d.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {proofUrlInfo && (
            <Card className="p-4 border-emerald-200 bg-emerald-50/50">
              <p className="text-xs font-semibold text-emerald-900">
                Proof of Delivery ({proofUrlInfo.parcelCode})
              </p>
              <a
                href={proofUrlInfo.signedUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-block text-xs font-semibold text-cyan-700 underline"
              >
                Open Short-Lived Signed Proof URL
              </a>
              <p className="mt-1 text-[11px] text-slate-500">
                Expires: {new Date(proofUrlInfo.expiresAt).toLocaleTimeString()}
              </p>
            </Card>
          )}

          <Card className="p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[#0a192f]">
              <RotateCcw className="h-4 w-4 text-cyan-600" />
              Request Return Pickup
            </h3>
            <form onSubmit={handleReturnSubmit} className="mt-3 space-y-3">
              <select
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                value={returnParcelId}
                onChange={(e) => setReturnParcelId(e.target.value)}
                required
              >
                <option value="">Select parcel...</option>
                {parcels.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.internal_parcel_code} - {p.description}
                  </option>
                ))}
              </select>
              <Input
                placeholder="Reason for return..."
                required
                value={returnReason}
                onChange={(e) => setReturnReason(e.target.value)}
              />
              <Button type="submit" size="sm" variant="outline" className="w-full" disabled={submitting}>
                Submit Return Request
              </Button>
            </form>
          </Card>

          <Card className="p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[#0a192f]">
              <HelpCircle className="h-4 w-4 text-cyan-600" />
              Support Desk
            </h3>
            <form onSubmit={handleTicketSubmit} className="mt-3 space-y-3">
              <Input
                placeholder="Subject"
                required
                value={ticketSubject}
                onChange={(e) => setTicketSubject(e.target.value)}
              />
              <textarea
                rows={2}
                placeholder="Describe your issue..."
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                value={ticketDesc}
                onChange={(e) => setTicketDesc(e.target.value)}
              />
              <Button type="submit" size="sm" className="w-full" disabled={submitting}>
                Create Support Ticket
              </Button>
            </form>
          </Card>
        </div>
      </div>
    </DashboardShell>
  );
}
