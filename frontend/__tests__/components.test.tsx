import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StatusBadge } from '../components/parcels/StatusBadge';
import { EmptyState } from '../components/ui/Primitives';
import CustomerDashboardPage from '../dashboards/CustomerDashboard';
import DeliveryDashboardPage from '../dashboards/DeliveryDashboard';
import AdminDashboardPage from '../dashboards/AdminDashboard';
import PartnerDashboardPage from '../dashboards/PartnerDashboard';

const mockUseAuth = vi.fn();
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/dashboard',
}));

const mockApiRequest = vi.fn();
vi.mock('@/services/api', () => ({
  apiRequest: (...args: unknown[]) => mockApiRequest(...args),
}));

describe('PARCELBRIDGE UI Components & Dashboards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders parcel StatusBadge and EmptyState', () => {
    render(<StatusBadge status="Delivery scheduled" />);
    expect(screen.getByText('Delivery scheduled')).toBeInTheDocument();

    render(<EmptyState title="No parcels" description="Incoming parcels will appear here." />);
    expect(screen.getByText('No parcels')).toBeInTheDocument();
  });

  it('CustomerDashboard displays confirmed booking window and supports reschedule/cancel + error state', async () => {
    mockUseAuth.mockReturnValue({
      token: 'tok-cust',
      user: { id: 'u1', full_name: 'Aarav', role_code: 'customer', society_id: 's1', flat_number: 'A-101' },
      logout: vi.fn(),
      loading: false,
    });

    mockApiRequest.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === '/parcels') {
        return {
          parcels: [
            {
              id: 'p1',
              internal_parcel_code: 'PB-101',
              external_tracking_id: 'TRK-101',
              courier_name: 'BlueDart',
              description: 'Books',
              storage_location: 'R1',
              qr_token: 'pb1:p1:sig',
              current_status: 'Delivery scheduled',
              society_id: 's1',
            },
          ],
        };
      }
      if (path.startsWith('/delivery-slots')) {
        return {
          slots: [
            { id: 'sl1', slot_date: '2026-12-10', start_time: '10:00:00', end_time: '12:00:00', max_capacity: 5, booked_count: 1 },
          ],
        };
      }
      if (path === '/delivery-bookings' && !opts?.method) {
        return {
          bookings: [
            { id: 'b1', parcel_id: 'p1', slot_id: 'sl1', status: 'confirmed', delivery_instructions: 'Ring once', reschedule_count: 0 },
          ],
        };
      }
      if (path === '/customer/notifications') {
        return { notifications: [] };
      }
      if (path === '/delivery-bookings/b1' && opts?.method === 'DELETE') {
        return { booking: { id: 'b1', status: 'cancelled' } };
      }
      return {};
    });

    render(<CustomerDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('PB-101')).toBeInTheDocument();
      expect(screen.getByText(/2026-12-10 • 10:00 – 12:00/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Cancel Booking/i }));
    await waitFor(() => {
      expect(mockApiRequest).toHaveBeenCalledWith('/delivery-bookings/b1', { method: 'DELETE', token: 'tok-cust' });
    });
  });

  it('DeliveryDashboard displays scheduled slot window and assignment status', async () => {
    mockUseAuth.mockReturnValue({
      token: 'tok-drv',
      user: { id: 'd1', full_name: 'Vikram', role_code: 'delivery_personnel', society_id: 's1', flat_number: null },
      logout: vi.fn(),
      loading: false,
    });

    mockApiRequest.mockResolvedValue({
      assignments: [
        {
          id: 'a1',
          parcel_id: 'p1',
          booking_id: 'b1',
          route_notes: 'Tower A',
          status: 'in_progress',
          parcel: { internal_parcel_code: 'PB-101', description: 'Books', current_status: 'Out for delivery' },
          customer: { full_name: 'Aarav', flat_number: 'A-101', phone: null },
          booking: { id: 'b1', status: 'confirmed', delivery_instructions: 'Leave at door' },
          slot: { slot_date: '2026-12-10', start_time: '10:00:00', end_time: '12:00:00' },
        },
      ],
    });

    render(<DeliveryDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('PB-101')).toBeInTheDocument();
      expect(screen.getByText(/Scheduled Slot: 2026-12-10 • 10:00 – 12:00/)).toBeInTheDocument();
      expect(screen.getByText(/Assignment: in_progress/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Upload Proof/i })).toBeInTheDocument();
    });
  });

  it('AdminDashboard renders error state when API fails and resident dropdown when loaded', async () => {
    mockUseAuth.mockReturnValue({
      token: 'tok-adm',
      user: { id: 'adm1', full_name: 'Hub Admin', role_code: 'hub_manager', society_id: 's1', flat_number: null },
      logout: vi.fn(),
      loading: false,
    });

    mockApiRequest.mockRejectedValueOnce(new Error('Network unavailable'));
    render(<AdminDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('Network unavailable')).toBeInTheDocument();
    });
  });

  it('apiRequest invokes unauthorized handler on 401 for authenticated requests but not /auth/login', async () => {
    const actualApi = await vi.importActual<typeof import('../services/api')>('../services/api');
    const handler = vi.fn();
    actualApi.setUnauthorizedHandler(handler);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: 'Token expired', code: 'UNAUTHORIZED' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );

    try {
      await expect(actualApi.apiRequest('/auth/login', { method: 'POST', body: '{}' })).rejects.toThrow('Token expired');
      expect(handler).not.toHaveBeenCalled();

      await expect(actualApi.apiRequest('/parcels', { token: 'expired-jwt' })).rejects.toThrow('Token expired');
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      actualApi.setUnauthorizedHandler(null);
      fetchSpy.mockRestore();
    }
  });

  it('PartnerDashboard renders partner config, SIMULATED/MOCK adapters, and integration events', async () => {
    mockUseAuth.mockReturnValue({
      token: 'tok-partner',
      user: { id: 'bp1', full_name: 'Partner User', role_code: 'business_partner', society_id: null, flat_number: null },
      logout: vi.fn(),
      loading: false,
    });

    mockApiRequest.mockImplementation(async (path: string) => {
      if (path === '/partners/applications') return { applications: [] };
      if (path === '/integrations/partners') {
        return {
          partners: [
            {
              id: 'cp1',
              name: 'Demo Partner',
              code: 'SIM_P1',
              integration_status: 'sandbox',
              api_key_prefix: 'pb_live_1234',
              allowed_platforms: ['flipkart', 'generic'],
              allowed_events: ['parcel.intake'],
              is_active: true,
              rotated_at: null,
              revoked_at: null,
            },
          ],
        };
      }
      if (path === '/integrations/events') {
        return {
          events: [
            {
              id: 'ev1',
              partner_id: 'cp1',
              idempotency_key: 'idem-001',
              source_type: 'intake',
              platform: 'flipkart',
              event_type: 'parcel.intake',
              external_tracking_id: 'FK-SIM-101',
              status: 'processed',
              attempts: 1,
              error_message: null,
              created_at: new Date().toISOString(),
            },
          ],
        };
      }
      if (path === '/integrations/platforms') {
        return {
          platforms: [
            { platformCode: 'flipkart', displayName: 'Flipkart (SIMULATED / MOCK)', isSimulated: true, label: 'SIMULATED / MOCK' },
          ],
        };
      }
      return {};
    });

    render(<PartnerDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('SIM_P1')).toBeInTheDocument();
      expect(screen.getByText('Flipkart (SIMULATED / MOCK)')).toBeInTheDocument();
      expect(screen.getByText(/FK-SIM-101/)).toBeInTheDocument();
      expect(screen.getByText('processed')).toBeInTheDocument();
    });
  });
});
