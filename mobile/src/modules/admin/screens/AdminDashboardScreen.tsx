// =============================================================================
// Warraa — Admin Module: Operations Dashboard
// Split-screen: system metrics + disputed order overrides
// =============================================================================

import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  FlatList,
  Alert,
  ActivityIndicator,
  SafeAreaView,
  ScrollView,
  RefreshControl,
} from 'react-native';
import { AdminApi, OrdersApi } from '../../services/api';

// ─── Types ────────────────────────────────────────────────────────────────────

interface PlatformMetrics {
  total_escrow_pgk:         number;
  total_disbursed_pgk:      number;
  active_orders:            number;
  disputed_orders:          number;
  drivers_online:           number;
  orders_today:             number;
}

interface DisputedOrder {
  id:                string;
  customer_id:       string;
  driver_id:         string | null;
  status:            string;
  amount:            string;
  dispute_reason:    string | null;
  dispute_raised_at: string | null;
  created_at:        string;
  volume_requested_l:number;
}

// =============================================================================
// METRIC CARD
// =============================================================================

interface MetricCardProps {
  label:    string;
  value:    string;
  icon:     string;
  accent:   string;
  sublabel?:string;
}

function MetricCard({ label, value, icon, accent, sublabel }: MetricCardProps): React.JSX.Element {
  return (
    <View style={[metricStyles.card, { borderTopColor: accent }]}>
      <Text style={metricStyles.icon}>{icon}</Text>
      <Text style={[metricStyles.value, { color: accent }]}>{value}</Text>
      <Text style={metricStyles.label}>{label}</Text>
      {sublabel && <Text style={metricStyles.sublabel}>{sublabel}</Text>}
    </View>
  );
}

const metricStyles = StyleSheet.create({
  card: {
    width:         '47%',
    backgroundColor:'#fff',
    borderTopWidth: 4,
    borderRadius:  12,
    padding:       14,
    marginBottom:  12,
    shadowColor:   '#000',
    shadowOpacity: 0.05,
    shadowRadius:  6,
    elevation:     2,
  },
  icon:     { fontSize: 22, marginBottom: 6 },
  value:    { fontSize: 26, fontWeight: '900', letterSpacing: -0.5, marginBottom: 2 },
  label:    { fontSize: 12, color: '#64748B', fontWeight: '600' },
  sublabel: { fontSize: 11, color: '#94A3B8', marginTop: 2 },
});

// =============================================================================
// DISPUTE ROW
// =============================================================================

interface DisputeRowProps {
  order:        DisputedOrder;
  onRelease:    (id: string) => void;
  onRefund:     (id: string) => void;
  acting:       string | null;
}

function DisputeRow({ order, onRelease, onRefund, acting }: DisputeRowProps): React.JSX.Element {
  const isActing = acting === order.id;
  const amount   = parseFloat(order.amount || '0').toFixed(2);
  const raisedAt = order.dispute_raised_at
    ? new Date(order.dispute_raised_at).toLocaleDateString('en-PG')
    : '—';

  return (
    <View style={disputeStyles.row}>
      {/* ID + amount */}
      <View style={disputeStyles.rowHeader}>
        <Text style={disputeStyles.orderId}>#{order.id.slice(0, 8).toUpperCase()}</Text>
        <Text style={disputeStyles.amount}>PGK {amount}</Text>
      </View>

      {/* Dispute reason */}
      <Text style={disputeStyles.reason} numberOfLines={2}>
        {order.dispute_reason ?? 'No reason provided'}
      </Text>

      <Text style={disputeStyles.meta}>
        Raised: {raisedAt} · {(order.volume_requested_l / 1000).toFixed(1)}kL water
      </Text>

      {/* Admin actions */}
      {isActing ? (
        <ActivityIndicator color="#7C3AED" style={{ marginTop: 10 }} />
      ) : (
        <View style={disputeStyles.actions}>
          <TouchableOpacity
            style={[disputeStyles.actionBtn, disputeStyles.releaseBtn]}
            onPress={() => onRelease(order.id)}
          >
            <Text style={disputeStyles.actionBtnText}>Release to Driver</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[disputeStyles.actionBtn, disputeStyles.refundBtn]}
            onPress={() => onRefund(order.id)}
          >
            <Text style={disputeStyles.actionBtnText}>Refund Customer</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const disputeStyles = StyleSheet.create({
  row: {
    backgroundColor: '#fff',
    borderRadius:    12,
    padding:         14,
    marginBottom:    10,
    borderLeftWidth: 4,
    borderLeftColor: '#EF4444',
    shadowColor:     '#000',
    shadowOpacity:   0.05,
    shadowRadius:    4,
    elevation:       2,
  },
  rowHeader:    { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  orderId:      { fontSize: 13, fontWeight: '700', color: '#1E293B', fontFamily: 'monospace' },
  amount:       { fontSize: 16, fontWeight: '800', color: '#7C3AED' },
  reason:       { fontSize: 13, color: '#475569', lineHeight: 18, marginBottom: 6 },
  meta:         { fontSize: 11, color: '#94A3B8', marginBottom: 10 },
  actions:      { flexDirection: 'row', gap: 8 },
  actionBtn:    { flex: 1, borderRadius: 8, paddingVertical: 10, alignItems: 'center' },
  releaseBtn:   { backgroundColor: '#059669' },
  refundBtn:    { backgroundColor: '#DC2626' },
  actionBtnText:{ color: '#fff', fontWeight: '700', fontSize: 12 },
});

// =============================================================================
// ADMIN DASHBOARD SCREEN
// =============================================================================

// Mock metrics — replace with real AdminApi.metrics() call
const MOCK_METRICS: PlatformMetrics = {
  total_escrow_pgk:     24_800,
  total_disbursed_pgk:  187_430,
  active_orders:        12,
  disputed_orders:      3,
  drivers_online:       8,
  orders_today:         47,
};

export default function AdminDashboardScreen(): React.JSX.Element {
  const [metrics, setMetrics]         = useState<PlatformMetrics | null>(null);
  const [disputes, setDisputes]       = useState<DisputedOrder[]>([]);
  const [loading, setLoading]         = useState(true);
  const [refreshing, setRefreshing]   = useState(false);
  const [acting, setActing]           = useState<string | null>(null);
  const [activeTab, setActiveTab]     = useState<'metrics' | 'disputes'>('metrics');

  const fetchData = useCallback(async () => {
    try {
      // Fetch disputed orders
      const disputeRes = await OrdersApi.list('disputed');
      setDisputes(disputeRes.data ?? []);

      // In production, fetch real metrics from /admin/metrics
      setMetrics(MOCK_METRICS);
    } catch (err: any) {
      Alert.alert('Error loading data', err.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);

  const handleRelease = useCallback(async (id: string) => {
    Alert.alert(
      'Release Escrow to Driver?',
      'This will mark the delivery as confirmed and disburse payment to the driver.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Release',
          style: 'destructive',
          onPress: async () => {
            setActing(id);
            try {
              await OrdersApi.release(id);
              Alert.alert('Released', 'Escrow has been paid out to the driver.');
              await fetchData();
            } catch (err: any) {
              Alert.alert('Failed', err.message);
            } finally {
              setActing(null);
            }
          },
        },
      ],
    );
  }, [fetchData]);

  const handleRefund = useCallback(async (id: string) => {
    Alert.alert(
      'Refund Customer?',
      'This will void the escrow and return funds to the customer. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Refund',
          style: 'destructive',
          onPress: async () => {
            setActing(id);
            try {
              await OrdersApi.refund(id);
              Alert.alert('Refunded', 'Customer will receive their Kina back within 24 hours.');
              await fetchData();
            } catch (err: any) {
              Alert.alert('Failed', err.message);
            } finally {
              setActing(null);
            }
          },
        },
      ],
    );
  }, [fetchData]);

  if (loading) {
    return (
      <SafeAreaView style={styles.safe}>
        <ActivityIndicator size="large" color="#7C3AED" style={{ marginTop: 80 }} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      {/* ── Header ──────────────────────────────────────────────────────── */}
      <View style={styles.header}>
        <View>
          <Text style={styles.headerTitle}>Warraa Admin</Text>
          <Text style={styles.headerSub}>Port Moresby Operations Centre</Text>
        </View>
        <View style={styles.liveIndicator}>
          <View style={styles.liveDot} />
          <Text style={styles.liveText}>LIVE</Text>
        </View>
      </View>

      {/* ── Tab switcher ────────────────────────────────────────────────── */}
      <View style={styles.tabBar}>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'metrics' && styles.tabActive]}
          onPress={() => setActiveTab('metrics')}
        >
          <Text style={[styles.tabText, activeTab === 'metrics' && styles.tabTextActive]}>
            📊 Metrics
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'disputes' && styles.tabActive]}
          onPress={() => setActiveTab('disputes')}
        >
          <Text style={[styles.tabText, activeTab === 'disputes' && styles.tabTextActive]}>
            ⚠️ Disputes ({disputes.length})
          </Text>
        </TouchableOpacity>
      </View>

      {/* ── Metrics panel ───────────────────────────────────────────────── */}
      {activeTab === 'metrics' && metrics && (
        <ScrollView
          contentContainerStyle={styles.metricsScroll}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchData(); }} />}
        >
          <Text style={styles.sectionTitle}>Escrow & Payouts</Text>
          <View style={styles.metricsGrid}>
            <MetricCard
              icon="🔒"
              label="Total Escrow Capital"
              value={`PGK ${metrics.total_escrow_pgk.toLocaleString()}`}
              accent="#F59E0B"
              sublabel="Currently locked"
            />
            <MetricCard
              icon="💸"
              label="Completed Disbursements"
              value={`PGK ${metrics.total_disbursed_pgk.toLocaleString()}`}
              accent="#059669"
              sublabel="All time"
            />
          </View>

          <Text style={styles.sectionTitle}>Today's Operations</Text>
          <View style={styles.metricsGrid}>
            <MetricCard
              icon="📦"
              label="Active Orders"
              value={String(metrics.active_orders)}
              accent="#3B82F6"
            />
            <MetricCard
              icon="🚛"
              label="Drivers Online"
              value={String(metrics.drivers_online)}
              accent="#8B5CF6"
            />
            <MetricCard
              icon="✅"
              label="Orders Today"
              value={String(metrics.orders_today)}
              accent="#0D9488"
            />
            <MetricCard
              icon="⚠️"
              label="Disputed Orders"
              value={String(metrics.disputed_orders)}
              accent="#EF4444"
              sublabel="Requires action"
            />
          </View>
        </ScrollView>
      )}

      {/* ── Disputes panel ──────────────────────────────────────────────── */}
      {activeTab === 'disputes' && (
        <FlatList
          data={disputes}
          keyExtractor={(d) => d.id}
          contentContainerStyle={styles.disputesList}
          onRefresh={() => { setRefreshing(true); fetchData(); }}
          refreshing={refreshing}
          renderItem={({ item }) => (
            <DisputeRow
              order={item}
              onRelease={handleRelease}
              onRefund={handleRefund}
              acting={acting}
            />
          )}
          ListHeaderComponent={
            disputes.length > 0
              ? <Text style={styles.disputesHeader}>
                  {disputes.length} dispute{disputes.length !== 1 ? 's' : ''} pending review
                </Text>
              : null
          }
          ListEmptyComponent={
            <View style={styles.emptyState}>
              <Text style={styles.emptyIcon}>✅</Text>
              <Text style={styles.emptyTitle}>No active disputes</Text>
              <Text style={styles.emptySub}>All orders are running smoothly.</Text>
            </View>
          }
        />
      )}
    </SafeAreaView>
  );
}

// =============================================================================
// STYLES
// =============================================================================

const styles = StyleSheet.create({
  safe:           { flex: 1, backgroundColor: '#F1F5F9' },

  header: {
    backgroundColor:'#1E1B4B',
    flexDirection:  'row',
    justifyContent: 'space-between',
    alignItems:     'center',
    paddingHorizontal: 20,
    paddingTop:     16,
    paddingBottom:  20,
  },
  headerTitle:    { fontSize: 22, fontWeight: '800', color: '#fff' },
  headerSub:      { fontSize: 12, color: '#A5B4FC', marginTop: 2 },
  liveIndicator:  { flexDirection: 'row', alignItems: 'center', gap: 6 },
  liveDot: {
    width:          8,
    height:         8,
    borderRadius:   4,
    backgroundColor:'#4ADE80',
  },
  liveText:       { color: '#4ADE80', fontSize: 12, fontWeight: '700', letterSpacing: 1 },

  tabBar: {
    flexDirection:  'row',
    backgroundColor:'#fff',
    borderBottomWidth: 1,
    borderBottomColor:'#E2E8F0',
  },
  tab: {
    flex:           1,
    paddingVertical:12,
    alignItems:     'center',
    borderBottomWidth: 3,
    borderBottomColor:'transparent',
  },
  tabActive:      { borderBottomColor: '#7C3AED' },
  tabText:        { fontSize: 14, fontWeight: '600', color: '#94A3B8' },
  tabTextActive:  { color: '#7C3AED' },

  metricsScroll:  { padding: 16, paddingBottom: 48 },
  metricsGrid: {
    flexDirection:  'row',
    flexWrap:       'wrap',
    gap:            12,
    marginBottom:   20,
  },
  sectionTitle:   { fontSize: 14, fontWeight: '700', color: '#64748B', marginBottom: 10, letterSpacing: 0.5, textTransform: 'uppercase' },

  disputesList:   { padding: 16, paddingBottom: 48 },
  disputesHeader: { fontSize: 13, color: '#EF4444', fontWeight: '600', marginBottom: 12 },

  emptyState:     { alignItems: 'center', paddingTop: 80 },
  emptyIcon:      { fontSize: 48, marginBottom: 12 },
  emptyTitle:     { fontSize: 18, fontWeight: '700', color: '#334155', marginBottom: 6 },
  emptySub:       { fontSize: 13, color: '#94A3B8', textAlign: 'center' },
});
