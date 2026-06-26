// =============================================================================
// Warraa — Customer Module: Order Screen
// Volume selector → escrow lock status → live driver tracking map
// =============================================================================

import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Alert,
  ActivityIndicator,
  SafeAreaView,
} from 'react-native';
import MapView, { Marker, Circle, PROVIDER_GOOGLE } from 'react-native-maps';
import * as Location from 'expo-location';
import { OrdersApi, type CreateOrderPayload } from '../../services/api';

// ─── Volume options ───────────────────────────────────────────────────────────

interface VolumeOption {
  id: string;
  gallons: number;
  litres: number;
  price_pgk: number;
  label: string;
}

const VOLUME_OPTIONS: VolumeOption[] = [
  { id: 'v1', gallons: 250,  litres: 1_136, price_pgk: 85,  label: '250 Gal / 1,136 L' },
  { id: 'v2', gallons: 500,  litres: 2_273, price_pgk: 160, label: '500 Gal / 2,273 L' },
  { id: 'v3', gallons: 1_000,litres: 4_546, price_pgk: 300, label: '1,000 Gal / 4,546 L' },
  { id: 'v4', gallons: 1_500,litres: 6_819, price_pgk: 440, label: '1,500 Gal / 6,819 L' },
];

// ─── Order Status config ──────────────────────────────────────────────────────

type OrderStatus = 'idle' | 'pending' | 'assigned' | 'dispatched' | 'delivered' | 'confirmed';

const STATUS_LABELS: Record<OrderStatus, string> = {
  idle:       'Select a volume to begin',
  pending:    'Kina Safely Held in Warraa Escrow — Finding your driver…',
  assigned:   'Driver Assigned — Preparing to depart',
  dispatched: 'Driver En Route to Your Location',
  delivered:  'Water Delivered — Please confirm receipt',
  confirmed:  'Order Complete — Thank you!',
};

const STATUS_COLORS: Record<OrderStatus, string> = {
  idle:       '#94A3B8',
  pending:    '#F59E0B',   // amber — escrow held
  assigned:   '#3B82F6',   // blue
  dispatched: '#8B5CF6',   // purple
  delivered:  '#10B981',   // green
  confirmed:  '#059669',   // dark green
};

// =============================================================================
// COMPONENT
// =============================================================================

export default function CustomerOrderScreen(): React.JSX.Element {
  const [selectedVolume, setSelectedVolume]   = useState<VolumeOption | null>(null);
  const [orderStatus, setOrderStatus]         = useState<OrderStatus>('idle');
  const [orderId, setOrderId]                 = useState<string | null>(null);
  const [loading, setLoading]                 = useState(false);
  const [userLocation, setUserLocation]       = useState<{ lat: number; lng: number } | null>(null);
  const [driverLocation, setDriverLocation]   = useState<{ lat: number; lng: number } | null>(null);

  // ── Acquire GPS on mount ──────────────────────────────────────────────────
  useEffect(() => {
    (async () => {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return;
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      setUserLocation({ lat: loc.coords.latitude, lng: loc.coords.longitude });
    })();
  }, []);

  // ── Poll order status when in-flight ─────────────────────────────────────
  useEffect(() => {
    if (!orderId || orderStatus === 'idle' || orderStatus === 'confirmed') return;

    const interval = setInterval(async () => {
      try {
        const res = await OrdersApi.get(orderId);
        const o   = res.data;
        setOrderStatus(o.status as OrderStatus);

        // If driver has been assigned, mock their coordinates for now
        // In production: driver pushes location via WebSocket / APNS
        if (o.status === 'dispatched') {
          setDriverLocation({ lat: -9.437, lng: 147.18 }); // placeholder
        }
      } catch { /* silently retry */ }
    }, 8_000);

    return () => clearInterval(interval);
  }, [orderId, orderStatus]);

  // ── Place order ───────────────────────────────────────────────────────────
  const placeOrder = useCallback(async () => {
    if (!selectedVolume || !userLocation) {
      Alert.alert('Location required', 'We need your GPS location to dispatch a driver.');
      return;
    }

    setLoading(true);
    try {
      const payload: CreateOrderPayload = {
        volume_requested_l: selectedVolume.litres,
        delivery_lng:       userLocation.lng,
        delivery_lat:       userLocation.lat,
      };

      const res = await OrdersApi.create(payload);
      setOrderId(res.data.orderId);
      setOrderStatus('pending');

      Alert.alert(
        'Order Placed',
        `PGK ${selectedVolume.price_pgk} is now secured in Warraa escrow. ` +
        'You will only be charged once water is delivered.',
      );
    } catch (err: any) {
      Alert.alert('Error', err.message ?? 'Failed to place order');
    } finally {
      setLoading(false);
    }
  }, [selectedVolume, userLocation]);

  // ── Confirm delivery ──────────────────────────────────────────────────────
  const confirmDelivery = useCallback(async () => {
    if (!orderId) return;
    setLoading(true);
    try {
      await OrdersApi.release(orderId);
      setOrderStatus('confirmed');
      Alert.alert('Thank you!', 'Payment has been released to your driver.');
    } catch (err: any) {
      Alert.alert('Error', err.message);
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll}>

        {/* ── Header ─────────────────────────────────────────────────────── */}
        <View style={styles.header}>
          <Text style={styles.headerTitle}>🚰 Warraa</Text>
          <Text style={styles.headerSub}>Water Delivery — Port Moresby</Text>
        </View>

        {/* ── Status badge ────────────────────────────────────────────────── */}
        <View style={[styles.statusBadge, { backgroundColor: STATUS_COLORS[orderStatus] + '22' }]}>
          <View style={[styles.statusDot, { backgroundColor: STATUS_COLORS[orderStatus] }]} />
          <Text style={[styles.statusText, { color: STATUS_COLORS[orderStatus] }]}>
            {STATUS_LABELS[orderStatus]}
          </Text>
        </View>

        {/* ── Escrow lock indicator ────────────────────────────────────────── */}
        {orderStatus === 'pending' && (
          <View style={styles.escrowCard}>
            <Text style={styles.escrowIcon}>🔒</Text>
            <View style={styles.escrowText}>
              <Text style={styles.escrowTitle}>Kina Safely Held in Warraa Escrow</Text>
              <Text style={styles.escrowSub}>
                PGK {selectedVolume?.price_pgk ?? '—'} is secured. Your driver will be
                released payment only after you confirm delivery.
              </Text>
            </View>
          </View>
        )}

        {/* ── Volume selector ──────────────────────────────────────────────── */}
        {orderStatus === 'idle' && (
          <>
            <Text style={styles.sectionTitle}>Select Water Volume</Text>
            <View style={styles.volumeGrid}>
              {VOLUME_OPTIONS.map((opt) => (
                <TouchableOpacity
                  key={opt.id}
                  style={[
                    styles.volumeCard,
                    selectedVolume?.id === opt.id && styles.volumeCardSelected,
                  ]}
                  onPress={() => setSelectedVolume(opt)}
                  activeOpacity={0.75}
                >
                  <Text style={styles.volumeLabel}>{opt.label}</Text>
                  <Text style={styles.volumePrice}>PGK {opt.price_pgk}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <TouchableOpacity
              style={[styles.primaryBtn, (!selectedVolume || loading) && styles.btnDisabled]}
              onPress={placeOrder}
              disabled={!selectedVolume || loading}
            >
              {loading
                ? <ActivityIndicator color="#fff" />
                : <Text style={styles.primaryBtnText}>Lock Escrow & Find Driver</Text>
              }
            </TouchableOpacity>
          </>
        )}

        {/* ── Live driver map ──────────────────────────────────────────────── */}
        {userLocation && orderStatus !== 'idle' && orderStatus !== 'confirmed' && (
          <>
            <Text style={styles.sectionTitle}>Live Tracking</Text>
            <MapView
              provider={PROVIDER_GOOGLE}
              style={styles.map}
              initialRegion={{
                latitude:       userLocation.lat,
                longitude:      userLocation.lng,
                latitudeDelta:  0.05,
                longitudeDelta: 0.05,
              }}
              mapType="standard"
              showsUserLocation
              showsMyLocationButton={false}
            >
              {/* 5km dispatch radius ring */}
              <Circle
                center={{ latitude: userLocation.lat, longitude: userLocation.lng }}
                radius={5000}
                fillColor="rgba(59,130,246,0.06)"
                strokeColor="rgba(59,130,246,0.3)"
                strokeWidth={1.5}
              />

              {/* Customer delivery pin */}
              <Marker
                coordinate={{ latitude: userLocation.lat, longitude: userLocation.lng }}
                title="Your Location"
                pinColor="#3B82F6"
              />

              {/* Driver pin (shown when dispatched) */}
              {driverLocation && (
                <Marker
                  coordinate={{ latitude: driverLocation.lat, longitude: driverLocation.lng }}
                  title="Your Driver"
                  description="En route with your water"
                >
                  <View style={styles.driverMarker}>
                    <Text style={styles.driverMarkerIcon}>🚛</Text>
                  </View>
                </Marker>
              )}
            </MapView>
          </>
        )}

        {/* ── Confirm delivery button ──────────────────────────────────────── */}
        {orderStatus === 'delivered' && (
          <TouchableOpacity
            style={[styles.primaryBtn, styles.btnGreen, loading && styles.btnDisabled]}
            onPress={confirmDelivery}
            disabled={loading}
          >
            {loading
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.primaryBtnText}>✓ Confirm Water Received & Release Payment</Text>
            }
          </TouchableOpacity>
        )}

        {/* ── Completion ───────────────────────────────────────────────────── */}
        {orderStatus === 'confirmed' && (
          <View style={styles.doneCard}>
            <Text style={styles.doneIcon}>✅</Text>
            <Text style={styles.doneTitle}>Delivery Complete</Text>
            <Text style={styles.doneSub}>Your driver has been paid. Thank you for using Warraa.</Text>
          </View>
        )}

      </ScrollView>
    </SafeAreaView>
  );
}

// =============================================================================
// STYLES
// =============================================================================

const BLUE  = '#1E40AF';
const TEAL  = '#0D9488';
const LIGHT = '#F8FAFC';

const styles = StyleSheet.create({
  safe:               { flex: 1, backgroundColor: LIGHT },
  scroll:             { padding: 16, paddingBottom: 48 },

  header:             { alignItems: 'center', marginBottom: 20, paddingTop: 8 },
  headerTitle:        { fontSize: 28, fontWeight: '800', color: BLUE, letterSpacing: -0.5 },
  headerSub:          { fontSize: 13, color: '#64748B', marginTop: 2 },

  statusBadge: {
    flexDirection:  'row',
    alignItems:     'center',
    borderRadius:   12,
    padding:        12,
    marginBottom:   16,
    gap:            8,
  },
  statusDot:          { width: 10, height: 10, borderRadius: 5 },
  statusText:         { fontSize: 13, fontWeight: '600', flex: 1 },

  escrowCard: {
    flexDirection:  'row',
    backgroundColor:'#FFFBEB',
    borderWidth:    1,
    borderColor:    '#FDE68A',
    borderRadius:   12,
    padding:        14,
    marginBottom:   18,
    alignItems:     'flex-start',
    gap:            12,
  },
  escrowIcon:         { fontSize: 24, marginTop: 2 },
  escrowText:         { flex: 1 },
  escrowTitle:        { fontSize: 14, fontWeight: '700', color: '#92400E', marginBottom: 4 },
  escrowSub:          { fontSize: 12, color: '#78350F', lineHeight: 18 },

  sectionTitle:       { fontSize: 16, fontWeight: '700', color: '#1E293B', marginBottom: 12 },

  volumeGrid:         { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 20 },
  volumeCard: {
    width:          '47%',
    backgroundColor:'#fff',
    borderWidth:    2,
    borderColor:    '#E2E8F0',
    borderRadius:   12,
    padding:        14,
    alignItems:     'center',
  },
  volumeCardSelected: { borderColor: BLUE, backgroundColor: '#EFF6FF' },
  volumeLabel:        { fontSize: 13, fontWeight: '600', color: '#334155', textAlign: 'center' },
  volumePrice:        { fontSize: 18, fontWeight: '800', color: BLUE, marginTop: 6 },

  primaryBtn: {
    backgroundColor: BLUE,
    borderRadius:    14,
    paddingVertical: 15,
    alignItems:      'center',
    marginTop:       4,
    marginBottom:    20,
  },
  btnGreen:           { backgroundColor: '#059669' },
  btnDisabled:        { opacity: 0.5 },
  primaryBtnText:     { color: '#fff', fontWeight: '700', fontSize: 15 },

  map: {
    width:         '100%',
    height:        260,
    borderRadius:  16,
    overflow:      'hidden',
    marginBottom:  20,
  },
  driverMarker: {
    backgroundColor: '#fff',
    borderRadius:    20,
    padding:         4,
    borderWidth:     2,
    borderColor:     '#8B5CF6',
  },
  driverMarkerIcon:   { fontSize: 22 },

  doneCard: {
    alignItems:     'center',
    padding:        32,
    backgroundColor:'#ECFDF5',
    borderRadius:   16,
  },
  doneIcon:           { fontSize: 48, marginBottom: 12 },
  doneTitle:          { fontSize: 20, fontWeight: '800', color: '#065F46' },
  doneSub:            { fontSize: 13, color: '#064E3B', textAlign: 'center', marginTop: 8 },
});
