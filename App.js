import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Alert,
  Platform,
} from 'react-native';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';

const BACKEND_URL = 'concierge-mvp-production-0be9ba74.up.railway.app';
const APP_API_KEY = 'g60SXWwLW2A_UbM7TzZxROsAaxVBd9yHqtEx71Zb3Zo';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export default function App() {
  const [expoPushToken, setExpoPushToken] = useState('');
  const [bookingType, setBookingType] = useState('dinner reservation');
  const [venueName, setVenueName] = useState('');
  const [venuePhone, setVenuePhone] = useState('');
  const [targetDate, setTargetDate] = useState('2026-12-12');
  const [preferredTime, setPreferredTime] = useState('07:30 PM');
  const [fallbackWindow, setFallbackWindow] = useState('06:30 PM to 09:00 PM');
  const [partySize, setPartySize] = useState('2');
  const [userName, setUserName] = useState('');
  const [userPhone, setUserPhone] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [triggerAt, setTriggerAt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [bookings, setBookings] = useState([]);

  const notificationListener = useRef();
  const responseListener = useRef();

  const authHeaders = {
    'Content-Type': 'application/json',
    'X-API-Key': APP_API_KEY,
  };

  const fetchBookings = async () => {
    try {
      const res = await fetch(`${BACKEND_URL}/bookings`, {
        headers: { 'X-API-Key': APP_API_KEY },
      });
      if (res.ok) {
        const data = await res.json();
        setBookings(Array.isArray(data) ? data : []);
      }
    } catch (e) {
      // Ignore transient polling errors
    }
  };

  useEffect(() => {
    registerForPushNotificationsAsync().then((token) => {
      if (token) setExpoPushToken(token);
    });

    fetchBookings();
    const interval = setInterval(fetchBookings, 4000);

    notificationListener.current = Notifications.addNotificationReceivedListener((notification) => {
      fetchBookings();
      const data = notification.request.content.data;
      if (data?.ics_base64) {
        promptSaveCalendar(data.ics_base64, data.booking_id);
      }
    });

    responseListener.current = Notifications.addNotificationResponseReceivedListener((response) => {
      fetchBookings();
      const data = response.notification.request.content.data;
      if (data?.ics_base64) {
        handleOpenIcsFile(data.ics_base64, data.booking_id);
      }
    });

    return () => {
      clearInterval(interval);
      if (notificationListener.current) {
        Notifications.removeNotificationSubscription(notificationListener.current);
      }
      if (responseListener.current) {
        Notifications.removeNotificationSubscription(responseListener.current);
      }
    };
  }, []);

  const promptSaveCalendar = (icsBase64, bookingId) => {
    Alert.alert(
      'Reservation Confirmed!',
      'Would you like to add this event to your calendar now?',
      [
        { text: 'Later', style: 'cancel' },
        { text: 'Add to Calendar', onPress: () => handleOpenIcsFile(icsBase64, bookingId) },
      ]
    );
  };

  const handleOpenIcsFile = async (icsBase64, bookingId = 'booking') => {
    try {
      const fileUri = `${FileSystem.cacheDirectory}concierge_${bookingId}.ics`;
      await FileSystem.writeAsStringAsync(fileUri, icsBase64, {
        encoding: FileSystem.EncodingType.Base64,
      });

      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(fileUri, {
          mimeType: 'text/calendar',
          dialogTitle: 'Add Reservation to Calendar',
          UTI: 'com.apple.ical.ics',
        });
      } else {
        Alert.alert('Saved', `Calendar file saved to ${fileUri}`);
      }
    } catch (err) {
      Alert.alert('Calendar Error', 'Could not open the .ics calendar invite.');
    }
  };

  const submitBooking = async () => {
    if (!userName || !userPhone || !venueName || !venuePhone) {
      Alert.alert('Missing Info', 'Please enter your name, phone, venue name, and venue phone.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        user_name: userName,
        user_phone: userPhone,
        user_email: userEmail || 'guest@example.com',
        expo_push_token: expoPushToken || 'ExponentPushToken[TEST_DEVICE]',
        booking_type: bookingType,
        venue_name: venueName,
        venue_phone: venuePhone,
        target_date: targetDate,
        preferred_time: preferredTime,
        fallback_window: fallbackWindow,
        party_size: parseInt(partySize, 10) || 2,
        trigger_at: triggerAt.trim() ? triggerAt.trim() : null,
      };

      const res = await fetch(`${BACKEND_URL}/bookings`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(payload),
      });

      const rawText = await res.text();
      let json = {};
      try {
        json = rawText ? JSON.parse(rawText) : {};
      } catch (e) {
        throw new Error(`Server returned HTTP ${res.status}: check that your Railway URL is reachable.`);
      }
      if (!res.ok) throw new Error(json.detail || `HTTP ${res.status} error`);

      await fetchBookings();
      Alert.alert(
        'Concierge Dispatched',
        triggerAt
          ? `Scheduled call for ${triggerAt}. Watch "My Bookings" below for live updates.`
          : `Calling ${venueName} now! Watch "My Bookings" below for live updates.`
      );
    } catch (error) {
      Alert.alert('Request Error', error.message);
    } finally {
      setSubmitting(false);
    }
  };

  const getStatusBadgeStyle = (status) => {
    switch (status) {
      case 'confirmed':
        return { bg: '#DCFCE7', text: '#166534' };
      case 'calling':
      case 'retrying':
      case 'scheduled':
        return { bg: '#FEF9C3', text: '#854D0E' };
      default:
        return { bg: '#FEE2E2', text: '#991B1B' };
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.header}>AI Concierge</Text>
      <Text style={styles.subHeader}>Automated Tee Times & Dinner Reservations</Text>

      <View style={styles.toggleRow}>
        {['dinner reservation', 'golf tee time'].map((type) => (
          <TouchableOpacity
            key={type}
            style={[styles.toggleBtn, bookingType === type && styles.toggleBtnActive]}
            onPress={() => setBookingType(type)}
          >
            <Text style={[styles.toggleText, bookingType === type && styles.toggleTextActive]}>
              {type.toUpperCase()}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={styles.label}>Venue Name</Text>
      <TextInput
        style={styles.input}
        placeholder="e.g., Monteverde or Sydney Marovitz"
        value={venueName}
        onChangeText={setVenueName}
      />

      <Text style={styles.label}>Venue Phone (E.164 format)</Text>
      <TextInput
        style={styles.input}
        placeholder="+13134505955"
        value={venuePhone}
        onChangeText={setVenuePhone}
        keyboardType="phone-pad"
      />

      <View style={styles.row}>
        <View style={styles.half}>
          <Text style={styles.label}>Date (YYYY-MM-DD)</Text>
          <TextInput style={styles.input} value={targetDate} onChangeText={setTargetDate} />
        </View>
        <View style={styles.half}>
          <Text style={styles.label}>Party Size</Text>
          <TextInput
            style={styles.input}
            value={partySize}
            onChangeText={setPartySize}
            keyboardType="numeric"
          />
        </View>
      </View>

      <View style={styles.row}>
        <View style={styles.half}>
          <Text style={styles.label}>Preferred Time</Text>
          <TextInput style={styles.input} value={preferredTime} onChangeText={setPreferredTime} />
        </View>
        <View style={styles.half}>
          <Text style={styles.label}>Fallback Window</Text>
          <TextInput
            style={styles.input}
            value={fallbackWindow}
            onChangeText={setFallbackWindow}
          />
        </View>
      </View>

      <Text style={styles.label}>Schedule Exact Call Time (Optional ISO, blank = Now)</Text>
      <TextInput
        style={styles.input}
        placeholder="2026-12-12T06:59:58"
        value={triggerAt}
        onChangeText={setTriggerAt}
      />

      <Text style={styles.sectionTitle}>Your Contact Info (Used on Call)</Text>
      <TextInput
        style={styles.input}
        placeholder="Full Name (e.g., Mr. Fox)"
        value={userName}
        onChangeText={setUserName}
      />
      <TextInput
        style={styles.input}
        placeholder="Callback Phone (+13134505955)"
        value={userPhone}
        onChangeText={setUserPhone}
        keyboardType="phone-pad"
      />
      <TextInput
        style={styles.input}
        placeholder="Email for Confirmations"
        value={userEmail}
        onChangeText={setUserEmail}
        keyboardType="email-address"
        autoCapitalize="none"
      />

      <TouchableOpacity
        style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
        onPress={submitBooking}
        disabled={submitting}
      >
        <Text style={styles.submitText}>
          {submitting ? 'Dispatching...' : 'Book via Voice AI Concierge'}
        </Text>
      </TouchableOpacity>

      <View style={styles.bookingsHeaderRow}>
        <Text style={styles.sectionTitle}>My Bookings (Live Status)</Text>
        <TouchableOpacity onPress={fetchBookings}>
          <Text style={styles.refreshLink}>Refresh</Text>
        </TouchableOpacity>
      </View>

      {bookings.length === 0 ? (
        <Text style={styles.emptyText}>No bookings dispatched yet.</Text>
      ) : (
        bookings.map((item) => {
          const badge = getStatusBadgeStyle(item.status);
          return (
            <View key={item.id} style={styles.card}>
              <View style={styles.cardTop}>
                <Text style={styles.cardTitle}>{item.venue_name}</Text>
                <View style={[styles.badge, { backgroundColor: badge.bg }]}>
                  <Text style={[styles.badgeText, { color: badge.text }]}>
                    {(item.status || 'unknown').toUpperCase()}
                  </Text>
                </View>
              </View>
              <Text style={styles.cardDetail}>
                {item.booking_type.toUpperCase()} â€¢ {item.party_size} ppl â€¢ {item.target_date}
              </Text>
              <Text style={styles.cardDetail}>
                Time: {item.booked_time ? `${item.booked_time} (Confirmed)` : `${item.preferred_time} (Requested)`}
              </Text>
              {item.confirmation_number ? (
                <Text style={styles.cardConf}>Confirmation #: {item.confirmation_number}</Text>
              ) : null}
              {item.notes ? <Text style={styles.cardNotes}>{item.notes}</Text> : null}

              {item.ics_base64 ? (
                <TouchableOpacity
                  style={styles.calBtn}
                  onPress={() => handleOpenIcsFile(item.ics_base64, item.id)}
                >
                  <Text style={styles.calBtnText}>Add to Calendar (.ics)</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

async function registerForPushNotificationsAsync() {
  if (!Device.isDevice) {
    return null;
  }

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') {
    return null;
  }

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'default',
      importance: Notifications.AndroidImportance.MAX,
    });
  }

  try {
    const tokenData = await Notifications.getExpoPushTokenAsync();
    return tokenData.data;
  } catch (e) {
    return null;
  }
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 55, paddingBottom: 60, backgroundColor: '#F8FAFC', flexGrow: 1 },
  header: { fontSize: 28, fontWeight: '800', color: '#0F172A' },
  subHeader: { fontSize: 14, color: '#475569', marginBottom: 20 },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: '#0F172A', marginTop: 15, marginBottom: 8 },
  toggleRow: { flexDirection: 'row', gap: 10, marginBottom: 15 },
  toggleBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    backgroundColor: '#FFF',
  },
  toggleBtnActive: { backgroundColor: '#0F172A', borderColor: '#0F172A' },
  toggleText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  toggleTextActive: { color: '#FFF' },
  label: { fontSize: 12, fontWeight: '600', color: '#334155', marginBottom: 4 },
  input: {
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    padding: 12,
    marginBottom: 12,
    fontSize: 15,
  },
  row: { flexDirection: 'row', gap: 10 },
  half: { flex: 1 },
  submitBtn: {
    backgroundColor: '#16A34A',
    paddingVertical: 16,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 10,
    marginBottom: 20,
  },
  submitText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
  bookingsHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
  },
  refreshLink: { fontSize: 14, fontWeight: '600', color: '#2563EB' },
  emptyText: { fontSize: 14, color: '#64748B', fontStyle: 'italic', marginBottom: 20 },
  card: {
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
  },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  cardTitle: { fontSize: 16, fontWeight: '700', color: '#0F172A', flex: 1, marginRight: 8 },
  badge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  badgeText: { fontSize: 11, fontWeight: '800' },
  cardDetail: { fontSize: 13, color: '#334155', marginBottom: 3 },
  cardConf: { fontSize: 13, fontWeight: '700', color: '#166534', marginTop: 4 },
  cardNotes: { fontSize: 12, color: '#475569', marginTop: 4 },
  calBtn: {
    backgroundColor: '#0F172A',
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
    marginTop: 10,
  },
  calBtnText: { color: '#FFF', fontSize: 13, fontWeight: '700' },
});