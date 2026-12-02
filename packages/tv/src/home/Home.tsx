import React from 'react';
import { Text, View } from 'react-native';

// What a release build shows until the real app screens land.
export function Home() {
  return (
    <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#0cc', fontSize: 48 }}>sbtlTV</Text>
      <Text style={{ color: '#888', fontSize: 20, marginTop: 12 }}>coming soon</Text>
    </View>
  );
}
