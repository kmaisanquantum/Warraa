// =============================================================================
// Warraa — Provider Module: Driver Dashboard
// Live job cards | Photo capture gate | Mark Delivered
// =============================================================================

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  FlatList,
  Alert,
  ActivityIndicator,
  SafeAreaView,
  Image,
  Modal,
} from 'react-native';
import { CameraView, CameraType, useCameraPermissions } from 'expo-camera';
import * as ImageManipulator from 'expo-image-manipulator';
import { OrdersApi } from '../../services/api';

// ─── Types ────────────────────────────────────────────────────────────────────

interface JobCard {
  id: string;
  status: string;
  volume_requested_l: number;
  delivery_lat: number;
  delivery_lng: number;
  amount: string;
  created_at: string;
  customer_name?: string;
}

// =============================================================================
// JOB CARD COMPONENT
// =============================================================================

interface JobCardProps {
  job: JobCard;
  onAccept:  (id: string) => void;
  onDeliver: (id: string) => void;
  accepting: string | null;
}

function JobCardView({ job, onAccept, onDeliver, accepting }: JobCardProps): React.JSX.Element {
  const isAccepting = accepting === job.id;
  const bountyPgk   = job.amount
    ? (parseFloat(job.amount) * 0.92).toFixed(2)  // 92% after 8% platform fee
    : '—';

  const statusColors: Record<string, string> = {
    pending:    '#F59E0B',
    assigned:   '#3B82F6',
    dispatched: '#8B5CF6',
    delivered:  '#10B981',
  };

  return (
    <View style={cardStyles.card}>
      {/* Header row */}
      <View style={cardStyles.cardHeader}>
        <View style={[cardStyles.statusPill, { backgroundColor: (statusColors[job.status] ?? '#94A3B8') + '22' }]}>
          <Text style={[cardStyles.statusPillText, { color: statusColors[job.status] ?? '#64748B' }]}>
            {job.status.toUpperCase()}
          </Text>
        </View>
        <Text style={cardStyles.timeText}>
          {new Date(job.created_at).toLocaleTimeString('en-PG', { hour: '2-digit', minute: '2-digit' })}
        </Text>
      </View>

      {/* Bounty payout — most salient info for driver */}
      <View style={cardStyles.bountyRow}>
        <Text style={cardStyles.bountyLabel}>Guaranteed Payout</Text>
        <Text style={cardStyles.bountyAmount}>PGK {bountyPgk}</Text>
      </View>

      {/* Job details */}
      <View style={cardStyles.detailsRow}>
        <View style={cardStyles.detailItem}>
          <Text style={cardStyles.detailIcon}>💧</Text>
          <Text style={cardStyles.detailText}>{(job.volume_requested_l / 1000).toFixed(1)}kL</Text>
        </View>
        <View style={cardStyles.detailItem}>
          <Text style={cardStyles.detailIcon}>📍</Text>
          <Text style={cardStyles.detailText}>
            {job.delivery_lat.toFixed(4)}, {job.delivery_lng.toFixed(4)}
          </Text>
        </View>
      </View>

      {/* Actions */}
      {job.status === 'pending' && (
        <TouchableOpacity
          style={[cardStyles.actionBtn, cardStyles.acceptBtn, isAccepting && cardStyles.btnDisabled]}
          onPress={() => onAccept(job.id)}
          disabled={isAccepting}
        >
          {isAccepting
            ? <ActivityIndicator color="#fff" size="small" />
            : <Text style={cardStyles.actionBtnText}>Accept Job — PGK {bountyPgk}</Text>
          }
        </TouchableOpacity>
      )}

      {job.status === 'dispatched' && (
        <TouchableOpacity
          style={[cardStyles.actionBtn, cardStyles.deliverBtn]}
          onPress={() => onDeliver(job.id)}
        >
          <Text style={cardStyles.actionBtnText}>📸 Take Meter Photo to Mark Delivered</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const cardStyles = StyleSheet.create({
  card: {
    backgroundColor: '#fff',
    borderRadius:    16,
    padding:         16,
    marginBottom:    12,
    shadowColor:     '#000',
    shadowOpacity:   0.06,
    shadowRadius:    8,
    shadowOffset:    { width: 0, height: 2 },
    elevation:       3,
  },
  cardHeader:     { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 10 },
  statusPill:     { borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3 },
  statusPillText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  timeText:       { fontSize: 12, color: '#94A3B8' },

  bountyRow:      { marginBottom: 12 },
  bountyLabel:    { fontSize: 12, color: '#64748B', fontWeight: '500', marginBottom: 2 },
  bountyAmount:   { fontSize: 30, fontWeight: '900', color: '#059669', letterSpacing: -1 },

  detailsRow:     { flexDirection: 'row', gap: 16, marginBottom: 14 },
  detailItem:     { flexDirection: 'row', alignItems: 'center', gap: 4 },
  detailIcon:     { fontSize: 14 },
  detailText:     { fontSize: 13, color: '#475569' },

  actionBtn: {
    borderRadius:   12,
    paddingVertical:13,
    alignItems:     'center',
  },
  acceptBtn:      { backgroundColor: '#1E40AF' },
  deliverBtn:     { backgroundColor: '#7C3AED' },
  btnDisabled:    { opacity: 0.5 },
  actionBtnText:  { color: '#fff', fontWeight: '700', fontSize: 14 },
});

// =============================================================================
// CAMERA MODAL — meter photo gate
// =============================================================================

interface CameraMeterModalProps {
  visible:   boolean;
  orderId:   string;
  onClose:   () => void;
  onSuccess: () => void;
}

function CameraMeterModal({ visible, orderId, onClose, onSuccess }: CameraMeterModalProps): React.JSX.Element {
  const [permission, requestPermission] = useCameraPermissions();
  const [photoUri, setPhotoUri]         = useState<string | null>(null);
  const [uploading, setUploading]       = useState(false);
  const cameraRef                       = useRef<CameraView>(null);

  const takePicture = async () => {
    if (!cameraRef.current) return;
    const photo = await cameraRef.current.takePictureAsync({ quality: 0.7 });
    if (!photo) return;

    // Resize to reasonable upload size
    const compressed = await ImageManipulator.manipulateAsync(
      photo.uri,
      [{ resize: { width: 1080 } }],
      { compress: 0.75, format: ImageManipulator.SaveFormat.JPEG },
    );
    setPhotoUri(compressed.uri);
  };

  const retake = () => setPhotoUri(null);

  const submitAndDeliver = async () => {
    if (!photoUri) return;
    setUploading(true);

    try {
      // In production: upload to S3/Cloudflare R2, get back CDN URL
      // For now, simulate upload with a placeholder URL
      const meter_photo_url = `https://cdn.warraa.com.pg/meters/${orderId}_${Date.now()}.jpg`;

      await OrdersApi.markDelivered(orderId, meter_photo_url);
      onSuccess();
    } catch (err: any) {
      Alert.alert('Upload failed', err.message);
    } finally {
      setUploading(false);
    }
  };

  if (!permission?.granted) {
    return (
      <Modal visible={visible} animationType="slide">
        <SafeAreaView style={cameraStyles.permWrap}>
          <Text style={cameraStyles.permText}>Camera access is needed to photograph the water meter.</Text>
          <TouchableOpacity style={cameraStyles.permBtn} onPress={requestPermission}>
            <Text style={cameraStyles.permBtnText}>Grant Camera Permission</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onClose} style={{ marginTop: 12 }}>
            <Text style={{ color: '#64748B', textAlign: 'center' }}>Cancel</Text>
          </TouchableOpacity>
        </SafeAreaView>
      </Modal>
    );
  }

  return (
    <Modal visible={visible} animationType="slide">
      <SafeAreaView style={cameraStyles.wrap}>
        <View style={cameraStyles.header}>
          <Text style={cameraStyles.headerTitle}>📸 Water Meter Photo</Text>
          <Text style={cameraStyles.headerSub}>Photograph the meter or valve reading as proof of delivery</Text>
        </View>

        {photoUri ? (
          <>
            <Image source={{ uri: photoUri }} style={cameraStyles.preview} resizeMode="cover" />
            <View style={cameraStyles.photoActions}>
              <TouchableOpacity style={cameraStyles.retakeBtn} onPress={retake}>
                <Text style={cameraStyles.retakeBtnText}>Retake</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[cameraStyles.confirmBtn, uploading && cameraStyles.btnDisabled]}
                onPress={submitAndDeliver}
                disabled={uploading}
              >
                {uploading
                  ? <ActivityIndicator color="#fff" />
                  : <Text style={cameraStyles.confirmBtnText}>✓ Confirm Delivery</Text>
                }
              </TouchableOpacity>
            </View>
          </>
        ) : (
          <>
            <CameraView
              ref={cameraRef}
              style={cameraStyles.camera}
              facing="back"
            />
            <View style={cameraStyles.cameraActions}>
              <TouchableOpacity style={cameraStyles.shutterBtn} onPress={takePicture}>
                <View style={cameraStyles.shutterInner} />
              </TouchableOpacity>
              <TouchableOpacity style={cameraStyles.cancelLink} onPress={onClose}>
                <Text style={cameraStyles.cancelLinkText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </>
        )}
      </SafeAreaView>
    </Modal>
  );
}

const cameraStyles = StyleSheet.create({
  wrap:           { flex: 1, backgroundColor: '#0F172A' },
  permWrap:       { flex: 1, backgroundColor: '#0F172A', justifyContent: 'center', padding: 32 },
  permText:       { color: '#CBD5E1', textAlign: 'center', fontSize: 16, lineHeight: 24, marginBottom: 24 },
  permBtn:        { backgroundColor: '#1E40AF', borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  permBtnText:    { color: '#fff', fontWeight: '700' },

  header:         { padding: 20, paddingBottom: 12 },
  headerTitle:    { fontSize: 20, fontWeight: '800', color: '#F8FAFC', marginBottom: 4 },
  headerSub:      { fontSize: 13, color: '#94A3B8', lineHeight: 18 },

  camera:         { flex: 1, marginHorizontal: 0 },
  preview:        { flex: 1 },

  cameraActions:  { padding: 24, alignItems: 'center', gap: 16 },
  shutterBtn: {
    width:         72,
    height:        72,
    borderRadius:  36,
    backgroundColor:'#fff',
    alignItems:    'center',
    justifyContent:'center',
    borderWidth:   4,
    borderColor:   '#94A3B8',
  },
  shutterInner: {
    width:         56,
    height:        56,
    borderRadius:  28,
    backgroundColor:'#fff',
    borderWidth:   2,
    borderColor:   '#1E293B',
  },
  cancelLink:     { paddingVertical: 8 },
  cancelLinkText: { color: '#94A3B8', fontSize: 14 },

  photoActions:   { flexDirection: 'row', padding: 20, gap: 12 },
  retakeBtn: {
    flex:          1,
    borderWidth:   2,
    borderColor:   '#475569',
    borderRadius:  12,
    paddingVertical:13,
    alignItems:    'center',
  },
  retakeBtnText:  { color: '#CBD5E1', fontWeight: '600' },
  confirmBtn: {
    flex:           2,
    backgroundColor:'#059669',
    borderRadius:   12,
    paddingVertical:13,
    alignItems:     'center',
  },
  confirmBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  btnDisabled:    { opacity: 0.5 },
});

// =============================================================================
// MAIN DRIVER DASHBOARD SCREEN
// =============================================================================

export default function DriverDashboardScreen(): React.JSX.Element {
  const [jobs, setJobs]               = useState<JobCard[]>([]);
  const [loading, setLoading]         = useState(true);
  const [accepting, setAccepting]     = useState<string | null>(null);
  const [cameraJob, setCameraJob]     = useState<string | null>(null);
  const [refreshing, setRefreshing]   = useState(false);

  const fetchJobs = useCallback(async () => {
    try {
      const res = await OrdersApi.list();
      setJobs(res.data ?? []);
    } catch (err: any) {
      Alert.alert('Error', err.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { fetchJobs(); }, [fetchJobs]);

  // Poll for new job offers every 10 seconds
  useEffect(() => {
    const interval = setInterval(fetchJobs, 10_000);
    return () => clearInterval(interval);
  }, [fetchJobs]);

  const handleAccept = useCallback(async (id: string) => {
    setAccepting(id);
    try {
      await OrdersApi.accept(id);
      await OrdersApi.markDispatched(id);
      Alert.alert('Job Accepted!', 'Head to the delivery location. Navigate via your maps app.');
      await fetchJobs();
    } catch (err: any) {
      Alert.alert('Could not accept', err.message);
    } finally {
      setAccepting(null);
    }
  }, [fetchJobs]);

  const handleDeliverSuccess = useCallback(async () => {
    setCameraJob(null);
    Alert.alert('Delivery logged!', 'Waiting for customer confirmation to release your payout.');
    await fetchJobs();
  }, [fetchJobs]);

  if (loading) {
    return (
      <SafeAreaView style={styles.safe}>
        <ActivityIndicator size="large" color="#1E40AF" style={{ marginTop: 60 }} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Driver Dashboard</Text>
        <Text style={styles.headerSub}>{jobs.length} active jobs</Text>
      </View>

      {/* Job list */}
      <FlatList
        data={jobs}
        keyExtractor={(j) => j.id}
        contentContainerStyle={styles.list}
        onRefresh={() => { setRefreshing(true); fetchJobs(); }}
        refreshing={refreshing}
        renderItem={({ item }) => (
          <JobCardView
            job={item}
            onAccept={handleAccept}
            onDeliver={(id) => setCameraJob(id)}
            accepting={accepting}
          />
        )}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.emptyIcon}>🔍</Text>
            <Text style={styles.emptyTitle}>No jobs right now</Text>
            <Text style={styles.emptySub}>New orders will appear here automatically.</Text>
          </View>
        }
      />

      {/* Camera modal — gated delivery trigger */}
      {cameraJob && (
        <CameraMeterModal
          visible={!!cameraJob}
          orderId={cameraJob}
          onClose={() => setCameraJob(null)}
          onSuccess={handleDeliverSuccess}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:         { flex: 1, backgroundColor: '#F1F5F9' },
  header: {
    backgroundColor:'#1E40AF',
    paddingHorizontal: 20,
    paddingTop:     16,
    paddingBottom:  20,
  },
  headerTitle:  { fontSize: 24, fontWeight: '800', color: '#fff' },
  headerSub:    { fontSize: 13, color: '#BFDBFE', marginTop: 2 },
  list:         { padding: 16, paddingTop: 12 },
  emptyState:   { alignItems: 'center', paddingTop: 80 },
  emptyIcon:    { fontSize: 48, marginBottom: 12 },
  emptyTitle:   { fontSize: 18, fontWeight: '700', color: '#334155', marginBottom: 6 },
  emptySub:     { fontSize: 13, color: '#94A3B8', textAlign: 'center' },
});
