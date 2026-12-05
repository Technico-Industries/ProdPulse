// src/components/RoleGate.tsx
//
// Route-level role check, using the same role the rest of the app uses
// (useAuthStore().user.role: 'admin' | 'supervisor'). Menus already hide
// entries a role can't use; this also covers deep links, typed web URLs and
// browser history. Firestore rules enforce the same split on the server.

import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { useAuthStore, type UserRole } from '../stores/authStore';

function AccessDenied() {
  const navigation = useNavigation<any>();
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Home'));
  return (
    <View style={styles.wrap} accessibilityRole="alert">
      <Ionicons name="lock-closed" size={40} color="#F0A8A8" />
      <Text style={styles.title}>Access denied</Text>
      <Text style={styles.body}>Your account doesn't have access to this page.</Text>
      <Pressable onPress={goBack} style={styles.btn} accessibilityRole="button">
        <Ionicons name="arrow-back" size={18} color="#ECEFF2" />
        <Text style={styles.btnText}>Go back</Text>
      </Pressable>
    </View>
  );
}

export function withRole<P extends object>(role: UserRole, Screen: React.ComponentType<P>) {
  return function RoleGated(props: P) {
    const userRole = useAuthStore((s) => s.user?.role ?? null);
    if (userRole !== role) return <AccessDenied />;
    return <Screen {...props} />;
  };
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10, backgroundColor: '#14181C' },
  title: { color: '#ECEFF2', fontSize: 22, fontWeight: '800', marginTop: 6 },
  body: { color: '#8A96A3', fontSize: 14, textAlign: 'center' },
  btn: {
    flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10, paddingHorizontal: 16, height: 44,
    borderRadius: 10, borderWidth: 1, borderColor: '#2C343C', backgroundColor: '#1D2329',
  },
  btnText: { color: '#ECEFF2', fontSize: 15, fontWeight: '700' },
});
