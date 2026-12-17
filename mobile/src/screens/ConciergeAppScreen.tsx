import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  SafeAreaView,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Alert,
  RefreshControl,
  Platform,
} from 'react-native';
import * as Notifications from 'expo-notifications';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL || 'https://your-domain.up.railway.app';
const APP_API_KEY = process.env.EXPO_PUBLIC_APP_API_KEY || 'your_app_api_key';

export interface BookingRecord {
  id: string;
  user_name: string;
  booking_type: string;
  channel: 'voice' | 'web';
  venue_name: string;
  venue_phone?: string;
  target_url?: string;
  target_date: string;
  preferred_time: string;
  fallback_window: string;
  party_size: number;
  status: string;
  booked_time?: string;
  confirmation_number?: string;
  notes?: string;
  ics_base64?: string;
  trigger_at?: string;
  created_at: string;
}

export interface VenueMatch {
  businessName: string;
  phoneNumber: string;
  formattedAddress: string;
  mapsUrl: string;
}

const CATEGORIES = [
  { label: 'Dining', value: 'reservation' },
  { label: 'Golf Tee Time', value: 'tee_time' },
  { label: 'Fitness', value: 'fitness_class' },
  { label: 'Doctor', value: 'doctor_appt' },
  { label: 'Tickets', value: 'tickets' },
];

async function apiFetch(path: string, options: RequestInit = {}) {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': APP_API_KEY, 'Bypass-Tunnel-Reminder': 'true', 'X-Github-Token': 'true',
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText || `HTTP ${res.status}`);
  }
  return res;
}

async function registerForPushNotificationsAsync(): Promise<string> {
  if (Platform.OS === 'web') return '';
  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') return '';
  try {
    const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
    const tokenData = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined
    );
    return tokenData.data;
  } catch (e) {
    console.log("Push token skipped (no EAS projectId configured):", e);
    return "";
  }
}

export function CreateBookingForm({
  expoPushToken,
  onCreated,
}: {
  expoPushToken: string;
  onCreated: () => void;
}) {
  const [channel, setChannel] = useState<'voice' | 'web'>('voice');
  const [bookingType, setBookingType] = useState('reservation');
  const [venueName, setVenueName] = useState('');
  const [venuePhone, setVenuePhone] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [portalUsername, setPortalUsername] = useState('');
  const [portalPassword, setPortalPassword] = useState('');
  const [targetDate, setTargetDate] = useState('2026-12-20');
  const [preferredTime, setPreferredTime] = useState('7:30 PM');
  const [fallbackWindow, setFallbackWindow] = useState('6:30 PM - 8:30 PM');
  const [partySize, setPartySize] = useState('2');
  const [triggerAt, setTriggerAt] = useState('');
  const [extraDetails, setExtraDetails] = useState('');
  const [userName, setUserName] = useState('');
  const [userPhone, setUserPhone] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [venueLookupStatus, setVenueLookupStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [venueMatches, setVenueMatches] = useState<VenueMatch[]>([]);
  // Kept for later use (e.g. linking to the venue); not part of the submit payload.
  const [venueMapsUrl, setVenueMapsUrl] = useState('');
  const latestVenueName = useRef('');
  const latestChannel = useRef(channel);
  const lastLookupQuery = useRef('');
  latestVenueName.current = venueName;
  latestChannel.current = channel;

  const runVenueLookup = useCallback(async (rawQuery: string) => {
    const query = rawQuery.trim();
    if (query.length < 3 || latestChannel.current !== 'voice') return;
    if (lastLookupQuery.current === query) return;
    lastLookupQuery.current = query;
    setVenueLookupStatus('loading');
    const isStale = () =>
      latestVenueName.current.trim() !== query || latestChannel.current !== 'voice';
    try {
      const res = await apiFetch('/lookup-venue', {
        method: 'POST',
        body: JSON.stringify({ query, regionCode: 'US' }),
      });
      const data = await res.json();
      if (isStale()) return;
      const results: VenueMatch[] = Array.isArray(data?.results) ? data.results : [];
      setVenueMatches(results);
      setVenueLookupStatus('done');
      const top = results[0];
      if (top && top.phoneNumber) {
        // Only fill the phone when the user has not entered one.
        setVenuePhone((prev) => (prev.trim() ? prev : top.phoneNumber));
        setVenueMapsUrl((prev) => prev || top.mapsUrl || '');
      }
    } catch {
      // Fail silently; the user can still type the phone number manually.
      if (isStale()) return;
      lastLookupQuery.current = '';
      setVenueMatches([]);
      setVenueLookupStatus('error');
    }
  }, []);

  // Debounced lookup while typing the venue name.
  useEffect(() => {
    if (channel !== 'voice' || venueName.trim().length < 3) {
      lastLookupQuery.current = '';
      setVenueMatches([]);
      setVenueLookupStatus('idle');
      return;
    }
    const timer = setTimeout(() => {
      runVenueLookup(venueName);
    }, 800);
    return () => clearTimeout(timer);
  }, [venueName, channel, runVenueLookup]);

  const applyVenueMatch = (match: VenueMatch) => {
    // Prevent the name change below from triggering another lookup.
    lastLookupQuery.current = (match.businessName || '').trim();
    setVenueName(match.businessName);
    if (match.phoneNumber) setVenuePhone(match.phoneNumber);
    setVenueMapsUrl(match.mapsUrl || '');
    setVenueMatches([]);
    setVenueLookupStatus('done');
  };

  const handleSubmit = async () => {
    if (!venueName || !userName || !userPhone || !userEmail) {
      Alert.alert('Missing Info', 'Please enter your contact details and venue name.');
      return;
    }
    if (channel === 'voice' && !venuePhone) {
      Alert.alert('Missing Phone', 'Please enter the venue phone number for a voice call.');
      return;
    }
    if (channel === 'web' && !targetUrl) {
      Alert.alert('Missing URL', 'Please enter the booking URL (Resy, OpenTable, Tock, Mindbody, ForeUP).');
      return;
    }

    setSubmitting(true);
    try {
      await apiFetch('/bookings', {
        method: 'POST',
        body: JSON.stringify({
          user_name: userName,
          user_phone: userPhone,
          user_email: userEmail,
          expo_push_token: expoPushToken,
          booking_type: bookingType,
          channel,
          venue_name: venueName,
          venue_phone: venuePhone,
          target_url: targetUrl,
          portal_username: portalUsername,
          portal_password: portalPassword,
          target_date: targetDate,
          preferred_time: preferredTime,
          fallback_window: fallbackWindow,
          party_size: parseInt(partySize, 10) || 1,
          extra_details: extraDetails,
          trigger_at: triggerAt.trim() ? triggerAt.trim() : null,
        }),
      });
      Alert.alert('Queued', `Concierge ${channel} booking scheduled for ${venueName}.`);
      setVenueName('');
      setExtraDetails('');
      onCreated();
    } catch (err: any) {
      Alert.alert('Booking Error', err.message || 'Failed to schedule booking.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ScrollView style={styles.formContainer} contentContainerStyle={{ paddingBottom: 40 }}>
      <Text style={styles.sectionTitle}>1. Execution Channel</Text>
      <View style={styles.segmentedRow}>
        {(['voice', 'web'] as const).map((ch) => (
          <TouchableOpacity
            key={ch}
            style={[styles.segmentBtn, channel === ch && styles.segmentBtnActive]}
            onPress={() => setChannel(ch)}
          >
            <Text style={[styles.segmentText, channel === ch && styles.segmentTextActive]}>
              {ch === 'voice' ? 'Voice AI Call' : 'Web Automation'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={styles.sectionTitle}>2. Category</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
        {CATEGORIES.map((cat) => (
          <TouchableOpacity
            key={cat.value}
            style={[styles.chip, bookingType === cat.value && styles.chipActive]}
            onPress={() => setBookingType(cat.value)}
          >
            <Text style={[styles.chipText, bookingType === cat.value && styles.chipTextActive]}>
              {cat.label}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <Text style={styles.sectionTitle}>3. Venue & Target</Text>
      <TextInput
        style={styles.input}
        placeholder="Venue / Course / Clinic Name"
        value={venueName}
        onChangeText={setVenueName}
        onBlur={() => runVenueLookup(venueName)}
      />
      {channel === 'voice' && venueLookupStatus === 'loading' ? (
        <Text style={styles.suggestHint}>Looking up venue...</Text>
      ) : null}
      {channel === 'voice' && venueMatches.length > 0 ? (
        <View style={styles.suggestBox}>
          <Text style={styles.suggestTitle}>Suggested matches</Text>
          {venueMatches.map((m, idx) => (
            <TouchableOpacity
              key={`${m.businessName}-${m.formattedAddress}-${idx}`}
              style={styles.suggestItem}
              onPress={() => applyVenueMatch(m)}
            >
              <Text style={styles.suggestName}>{m.businessName}</Text>
              {m.formattedAddress ? <Text style={styles.suggestAddr}>{m.formattedAddress}</Text> : null}
            </TouchableOpacity>
          ))}
        </View>
      ) : null}
      {channel === 'voice' ? (
        <TextInput
          style={styles.input}
          placeholder="Venue Phone (+13125550199)"
          keyboardType="phone-pad"
          value={venuePhone}
          onChangeText={setVenuePhone}
        />
      ) : (
        <>
          <TextInput
            style={styles.input}
            placeholder="Target URL (Resy, OpenTable, Tock, Mindbody, ForeUP)"
            autoCapitalize="none"
            value={targetUrl}
            onChangeText={setTargetUrl}
          />
          <TextInput
            style={styles.input}
            placeholder="Portal Username / Email (Optional)"
            autoCapitalize="none"
            value={portalUsername}
            onChangeText={setPortalUsername}
          />
          <TextInput
            style={styles.input}
            placeholder="Portal Password (Optional)"
            secureTextEntry
            value={portalPassword}
            onChangeText={setPortalPassword}
          />
        </>
      )}

      <Text style={styles.sectionTitle}>4. Date, Time & Party</Text>
      <View style={styles.row}>
        <TextInput
          style={[styles.input, { flex: 1, marginRight: 8 }]}
          placeholder="YYYY-MM-DD"
          value={targetDate}
          onChangeText={setTargetDate}
        />
        <TextInput
          style={[styles.input, { width: 90 }]}
          placeholder="Party"
          keyboardType="number-pad"
          value={partySize}
          onChangeText={setPartySize}
        />
      </View>
      <View style={styles.row}>
        <TextInput
          style={[styles.input, { flex: 1, marginRight: 8 }]}
          placeholder="Preferred (7:30 PM)"
          value={preferredTime}
          onChangeText={setPreferredTime}
        />
        <TextInput
          style={[styles.input, { flex: 1 }]}
          placeholder="Window (6:30 PM - 8:30 PM)"
          value={fallbackWindow}
          onChangeText={setFallbackWindow}
        />
      </View>
      <TextInput
        style={styles.input}
        placeholder="Trigger At ISO (Blank = Run Immediately)"
        autoCapitalize="none"
        value={triggerAt}
        onChangeText={setTriggerAt}
      />
      <TextInput
        style={[styles.input, { height: 70 }]}
        placeholder="Extra Details (Patio, walking, insurance, presale code...)"
        multiline
        value={extraDetails}
        onChangeText={setExtraDetails}
      />

      <Text style={styles.sectionTitle}>5. Your Contact Info</Text>
      <TextInput style={styles.input} placeholder="Full Name" value={userName} onChangeText={setUserName} />
      <TextInput
        style={styles.input}
        placeholder="Callback Phone"
        keyboardType="phone-pad"
        value={userPhone}
        onChangeText={setUserPhone}
      />
      <TextInput
        style={styles.input}
        placeholder="Email Address"
        keyboardType="email-address"
        autoCapitalize="none"
        value={userEmail}
        onChangeText={setUserEmail}
      />

      <TouchableOpacity style={styles.primaryBtn} onPress={handleSubmit} disabled={submitting}>
        {submitting ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={styles.primaryBtnText}>Dispatch Concierge</Text>
        )}
      </TouchableOpacity>
    </ScrollView>
  );
}

export function BookingsDashboard({ refreshSignal }: { refreshSignal: number }) {
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadBookings = useCallback(async () => {
    try {
      const res = await apiFetch('/bookings');
      const data = await res.json();
      setBookings(data);
    } catch (err: any) {
      Alert.alert('Load Error', err.message || 'Unable to fetch bookings.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadBookings();
  }, [loadBookings, refreshSignal]);

  const handleCancel = async (id: string) => {
    try {
      await apiFetch(`/bookings/${id}/cancel`, { method: 'POST' });
      loadBookings();
    } catch (err: any) {
      Alert.alert('Cancel Failed', err.message);
    }
  };

  const handleRetry = async (id: string) => {
    try {
      await apiFetch(`/bookings/${id}/retry`, { method: 'POST' });
      Alert.alert('Retrying', 'Concierge re-dispatched.');
      loadBookings();
    } catch (err: any) {
      Alert.alert('Retry Failed', err.message);
    }
  };

  const handleDownloadIcs = async (booking: BookingRecord) => {
    try {
      const fileUri = `${FileSystem.cacheDirectory}booking-${booking.id.slice(0, 8)}.ics`;
      if (booking.ics_base64) {
        await FileSystem.writeAsStringAsync(fileUri, booking.ics_base64, {
          encoding: FileSystem.EncodingType.Base64,
        });
      } else {
        const res = await apiFetch(`/bookings/${booking.id}/calendar.ics`);
        const icsText = await res.text();
        await FileSystem.writeAsStringAsync(fileUri, icsText, {
          encoding: FileSystem.EncodingType.UTF8,
        });
      }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(fileUri, { mimeType: 'text/calendar' });
      } else {
        Alert.alert('Saved', `Calendar invite written to ${fileUri}`);
      }
    } catch (err: any) {
      Alert.alert('Calendar Error', err.message || 'Could not export .ics file.');
    }
  };

  if (loading) {
    return <ActivityIndicator style={{ marginTop: 40 }} size="large" color="#111827" />;
  }

  return (
    <FlatList
      data={bookings}
      keyExtractor={(item) => item.id}
      contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            loadBookings();
          }}
        />
      }
      ListEmptyComponent={<Text style={styles.emptyText}>No bookings yet. Tap "New Request" to start.</Text>}
      renderItem={({ item }) => {
        const isConfirmed = item.status === 'confirmed';
        const isCancellable = ['scheduled', 'retrying'].includes(item.status);
        return (
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={styles.venueTitle}>{item.venue_name}</Text>
              <View style={[styles.badge, isConfirmed ? styles.badgeSuccess : styles.badgeNeutral]}>
                <Text style={[styles.badgeText, isConfirmed && { color: '#065F46' }]}>
                  {item.status.toUpperCase()}
                </Text>
              </View>
            </View>

            <Text style={styles.metaText}>
              {item.target_date} • {item.booked_time || item.preferred_time} • Party of {item.party_size} (
              {item.channel})
            </Text>

            {item.confirmation_number ? (
              <Text style={styles.confText}>Confirmation #: {item.confirmation_number}</Text>
            ) : null}

            {item.notes ? <Text style={styles.notesText}>{item.notes}</Text> : null}

            <View style={styles.actionRow}>
              {isConfirmed && (
                <TouchableOpacity style={styles.actionBtnPrimary} onPress={() => handleDownloadIcs(item)}>
                  <Text style={styles.actionBtnPrimaryText}>Add to Calendar (.ics)</Text>
                </TouchableOpacity>
              )}
              {isCancellable && (
                <TouchableOpacity style={styles.actionBtnDanger} onPress={() => handleCancel(item.id)}>
                  <Text style={styles.actionBtnDangerText}>Cancel</Text>
                </TouchableOpacity>
              )}
              {!isConfirmed && !isCancellable && (
                <TouchableOpacity style={styles.actionBtnSecondary} onPress={() => handleRetry(item.id)}>
                  <Text style={styles.actionBtnSecondaryText}>Retry Now</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        );
      }}
    />
  );
}

export default function ConciergeAppScreen() {
  const [activeTab, setActiveTab] = useState<'new' | 'list'>('new');
  const [expoPushToken, setExpoPushToken] = useState('');
  const [refreshSignal, setRefreshSignal] = useState(0);

  useEffect(() => {
    registerForPushNotificationsAsync().then(setExpoPushToken);
  }, []);

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.topBar}>
        <Text style={styles.headerTitle}>Concierge AI</Text>
        <View style={styles.tabSwitch}>
          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'new' && styles.tabBtnActive]}
            onPress={() => setActiveTab('new')}
          >
            <Text style={[styles.tabText, activeTab === 'new' && styles.tabTextActive]}>New Request</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'list' && styles.tabBtnActive]}
            onPress={() => {
              setRefreshSignal((s) => s + 1);
              setActiveTab('list');
            }}
          >
            <Text style={[styles.tabText, activeTab === 'list' && styles.tabTextActive]}>My Bookings</Text>
          </TouchableOpacity>
        </View>
      </View>

      {activeTab === 'new' ? (
        <CreateBookingForm
          expoPushToken={expoPushToken}
          onCreated={() => {
            setRefreshSignal((s) => s + 1);
            setActiveTab('list');
          }}
        />
      ) : (
        <BookingsDashboard refreshSignal={refreshSignal} />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F9FAFB' },
  topBar: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  headerTitle: { fontSize: 22, fontWeight: '700', color: '#111827', marginBottom: 10 },
  tabSwitch: { flexDirection: 'row', backgroundColor: '#F3F4F6', borderRadius: 8, padding: 3 },
  tabBtn: { flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 6 },
  tabBtnActive: { backgroundColor: '#FFFFFF' },
  tabText: { fontSize: 14, fontWeight: '600', color: '#6B7280' },
  tabTextActive: { color: '#111827' },
  formContainer: { padding: 16 },
  sectionTitle: { fontSize: 13, fontWeight: '700', color: '#374151', marginTop: 12, marginBottom: 6 },
  segmentedRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  segmentBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
  },
  segmentBtnActive: { backgroundColor: '#111827', borderColor: '#111827' },
  segmentText: { fontWeight: '600', color: '#374151' },
  segmentTextActive: { color: '#FFFFFF' },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: '#E5E7EB',
    marginRight: 8,
  },
  chipActive: { backgroundColor: '#111827' },
  chipText: { fontSize: 13, fontWeight: '600', color: '#374151' },
  chipTextActive: { color: '#FFFFFF' },
  suggestHint: { fontSize: 12, color: '#6B7280', marginBottom: 8 },
  suggestBox: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 8,
    marginBottom: 10,
    paddingHorizontal: 12,
    paddingTop: 8,
  },
  suggestTitle: { fontSize: 12, fontWeight: '700', color: '#6B7280', marginBottom: 4 },
  suggestItem: { paddingVertical: 8, borderTopWidth: 1, borderTopColor: '#F3F4F6' },
  suggestName: { fontSize: 14, fontWeight: '600', color: '#111827' },
  suggestAddr: { fontSize: 12, color: '#6B7280', marginTop: 2 },
  row: { flexDirection: 'row' },
  input: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    marginBottom: 10,
    color: '#111827',
  },
  primaryBtn: {
    backgroundColor: '#111827',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 12,
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  venueTitle: { fontSize: 16, fontWeight: '700', color: '#111827', flex: 1, marginRight: 8 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  badgeSuccess: { backgroundColor: '#D1FAE5' },
  badgeNeutral: { backgroundColor: '#F3F4F6' },
  badgeText: { fontSize: 11, fontWeight: '700', color: '#374151' },
  metaText: { fontSize: 13, color: '#4B5563', marginBottom: 4 },
  confText: { fontSize: 13, fontWeight: '700', color: '#065F46', marginBottom: 4 },
  notesText: { fontSize: 13, color: '#6B7280', marginTop: 4 },
  actionRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  actionBtnPrimary: { backgroundColor: '#111827', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  actionBtnPrimaryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  actionBtnSecondary: { backgroundColor: '#F3F4F6', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  actionBtnSecondaryText: { color: '#111827', fontSize: 13, fontWeight: '600' },
  actionBtnDanger: { backgroundColor: '#FEE2E2', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  actionBtnDangerText: { color: '#991B1B', fontSize: 13, fontWeight: '600' },
  emptyText: { textAlign: 'center', color: '#6B7280', marginTop: 40, fontSize: 15 },
});
