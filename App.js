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

const BACKEND_URL = 'https://YOUR_NGROK_DOMAIN.ngrok-free.app';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export default function App() {
  const [expoPushToken, setExpoPushToken] = useState('');
  const [bookingType, setBookingType] = useState('golf tee time');
  const [venueName, setVenueName] = useState('Sydney R. Marovitz Golf Course');
  const [venuePhone, setVenuePhone] = useState('+13122450909');
  const [targetDate, setTargetDate] = useState('2026-12-12');
  const [preferredTime, setPreferredTime] = useState('07:30 AM');
  const [fallbackWindow, setFallbackWindow] = useState('07:00 AM to 09:30 AM');
  const [partySize, setPartySize] = useState('4');
  const [userName, setUserName] = useState('');
  const [userPhone, setUserPhone] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [triggerAt, setTriggerAt] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const notificationListener = useRef();
  const responseListener = useRef();

  useEffect(() => {
    registerForPushNotificationsAsync().then((token) => {
      if (token) setExpoPushToken(token);
    });

    notificationListener.current = Notifications.addNotificationReceivedListener((notification) => {
      const data = notification.request.content.data;
      if (data?.ics_base64) {
        promptSaveCalendar(data.ics_base64, data.booking_id);
      }
    });

    responseListener.current = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data;
      if (data?.ics_base64) {
        handleOpenIcsFile(data.ics_base64, data.booking_id);
      }
    });

    return () => {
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
      Alert.alert('Missing Info', 'Please fill in your name, phone, venue name, and venue phone.');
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || 'Failed to schedule booking');

      Alert.alert(
        'Concierge Dispatched',
        triggerAt
          ? `Scheduled call for ${triggerAt}. You will get a push notification once booked.`
          : `Calling ${venueName} now! Watch for your confirmation notification.`
      );
    } catch (error) {
      Alert.alert('Request Error', error.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.header}>AI Concierge</Text>
      <Text style={styles.subHeader}>Automated Tee Times & Dinner Reservations</Text>

      <View style={styles.toggleRow}>
        {['golf tee time', 'dinner reservation'].map((type) => (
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
      <TextInput style={styles.input} value={venueName} onChangeText={setVenueName} />

      <Text style={styles.label}>Venue Phone (E.164 format)</Text>
      <TextInput
        style={styles.input}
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
        placeholder="Full Name"
        value={userName}
        onChangeText={setUserName}
      />
      <TextInput
        style={styles.input}
        placeholder="Callback Phone (+13125551234)"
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
    </ScrollView>
  );
}

async function registerForPushNotificationsAsync() {
  if (!Device.isDevice) {
    console.log('Must use physical device for Push Notifications');
    return null;
  }

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') {
    Alert.alert('Permission needed', 'Enable push notifications to receive booking confirmations.');
    return null;
  }

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'default',
      importance: Notifications.AndroidImportance.MAX,
    });
  }

  const tokenData = await Notifications.getExpoPushTokenAsync();
  return tokenData.data;
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 55, backgroundColor: '#F8FAFC', flexGrow: 1 },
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
    marginBottom: 40,
  },
  submitText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
});
