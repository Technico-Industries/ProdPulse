// src/screens/MyTeamScreen.tsx
//
// Supervisor-facing directory: the other active incharges registered under
// the SAME plant and workshop as the signed-in supervisor. Shows name and
// email only. Plant / workshop come from the supervisor's own users/{uid}
// doc (set on Register / Edit Incharge).

import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as Clipboard from 'expo-clipboard';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  SafeAreaView,
  FlatList,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '../services/firebase';
import { useAuthStore } from '../stores/authStore';
import WebRefreshButton from '../components/WebRefreshButton';

interface TeamMember {
  id: string;
  name: string;
  email: string;
}

export default function MyTeamScreen() {
  const navigation = useNavigation<any>();
  const user = useAuthStore((s) => s.user);

  const [plant, setPlant] = useState<string | null>(null);
  const [workshop, setWorkshop] = useState<string | null>(null);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
  }, []);

  const handleCopy = async (member: TeamMember) => {
    if (!member.email || member.email === '—') return;
    await Clipboard.setStringAsync(member.email);
    setCopiedId(member.id);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopiedId(null), 1500);
  };

  const fetchTeam = useCallback(async () => {
    if (!user) return;
    setLoadError(null);
    try {
      const meSnap = await getDoc(doc(db, 'users', user.uid));
      const me: any = meSnap.exists() ? meSnap.data() : {};
      const myPlant: string | null = me.plant ?? null;
      const myWorkshop: string | null = me.workshop ?? null;
      setPlant(myPlant);
      setWorkshop(myWorkshop);

      if (!myPlant || !myWorkshop) {
        setMembers([]);
        return;
      }

      const snap = await getDocs(
        query(
          collection(db, 'users'),
          where('role', '==', 'supervisor'),
          where('plant', '==', myPlant),
          where('workshop', '==', myWorkshop)
        )
      );
      const items: TeamMember[] = snap.docs
        .filter((d) => d.id !== user.uid && d.data().active !== false)
        .map((d) => {
          const data: any = d.data();
          return { id: d.id, name: data.name ?? 'Unnamed', email: data.email ?? '—' };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      setMembers(items);
    } catch (e) {
      console.error('[MyTeam] load failed', e);
      setLoadError('Could not load your team. Check your connection and try again.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user]);

  useFocusEffect(
    useCallback(() => {
      fetchTeam();
    }, [fetchTeam])
  );

  const handleRefresh = () => {
    setRefreshing(true);
    fetchTeam();
  };

  const missingAssignment = !loading && !loadError && (!plant || !workshop);

  return (
    <SafeAreaView style={styles.safeArea}>
      <Pressable onPress={() => navigation.goBack()} style={styles.backButton} hitSlop={12}>
        <Ionicons name="arrow-back" size={22} color="#8A96A3" />
        <Text style={styles.backText}>Back</Text>
      </Pressable>

      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>My Team</Text>
          <Text style={styles.subtitle}>
            {plant && workshop ? `Supervisors in ${plant} · ${workshop}` : 'Supervisors in your plant and workshop'}
          </Text>
        </View>
        <WebRefreshButton onRefresh={handleRefresh} refreshing={refreshing} />
      </View>

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator color="#F2A93B" size="large" />
        </View>
      ) : loadError ? (
        <View style={styles.centered}>
          <Ionicons name="alert-circle" size={22} color="#D64545" />
          <Text style={styles.errorText}>{loadError}</Text>
          <Pressable onPress={fetchTeam} style={styles.retryButton}>
            <Text style={styles.retryText}>Retry</Text>
          </Pressable>
        </View>
      ) : missingAssignment ? (
        <View style={styles.centered}>
          <Ionicons name="business-outline" size={28} color="#5C6670" />
          <Text style={styles.emptyText}>
            Your account has no {!plant ? 'plant' : 'workshop'} assigned yet. Ask an admin to set it in Manage Incharge.
          </Text>
        </View>
      ) : members.length === 0 ? (
        <View style={styles.centered}>
          <Ionicons name="people-outline" size={28} color="#5C6670" />
          <Text style={styles.emptyText}>No other supervisors in your plant and workshop</Text>
        </View>
      ) : (
        <FlatList
          data={members}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor="#F2A93B" />}
          renderItem={({ item }) => (
            <View style={styles.card}>
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>{item.name.slice(0, 2).toUpperCase()}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>{item.name}</Text>
                <Text style={styles.cardSubtitle} selectable>
                  {item.email}
                </Text>
              </View>
              {item.email && item.email !== '—' ? (
                <Pressable
                  onPress={() => handleCopy(item)}
                  hitSlop={8}
                  style={({ pressed }) => [
                    styles.copyButton,
                    copiedId === item.id && styles.copyButtonDone,
                    pressed && { opacity: 0.7 },
                  ]}
                  accessibilityLabel={`Copy ${item.name}'s email`}
                >
                  <Ionicons
                    name={copiedId === item.id ? 'checkmark' : 'copy-outline'}
                    size={15}
                    color={copiedId === item.id ? '#4C9A6A' : '#3E7CB1'}
                  />
                  <Text style={[styles.copyText, copiedId === item.id && styles.copyTextDone]}>
                    {copiedId === item.id ? 'Copied' : 'Copy'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          )}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#14181C' },
  backButton: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 20, marginTop: 12 },
  backText: { color: '#8A96A3', fontSize: 15 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingTop: 16, paddingBottom: 16 },
  title: { color: '#ECEFF2', fontSize: 22, fontWeight: '800' },
  subtitle: { color: '#8A96A3', fontSize: 13, marginTop: 4 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 30 },
  errorText: { color: '#F0A8A8', fontSize: 13.5, textAlign: 'center' },
  emptyText: { color: '#5C6670', fontSize: 14, textAlign: 'center' },
  retryButton: {
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    marginTop: 4,
  },
  retryText: { color: '#ECEFF2', fontSize: 13, fontWeight: '600' },
  listContent: { paddingHorizontal: 20, paddingBottom: 40, gap: 12 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#1D2329',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 12,
    padding: 14,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#3E7CB1',
    backgroundColor: '#3E7CB122',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 13, fontWeight: '800', color: '#3E7CB1' },
  cardTitle: { color: '#ECEFF2', fontSize: 15, fontWeight: '700' },
  cardSubtitle: { color: '#8A96A3', fontSize: 12.5, marginTop: 2 },
  copyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderColor: '#3E7CB1',
    backgroundColor: '#3E7CB122',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  copyButtonDone: { borderColor: '#4C9A6A', backgroundColor: '#4C9A6A22' },
  copyText: { color: '#3E7CB1', fontSize: 12, fontWeight: '700' },
  copyTextDone: { color: '#4C9A6A' },
});
