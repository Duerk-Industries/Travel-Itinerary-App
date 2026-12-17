import React, { forwardRef } from 'react';
import { ScrollView, type ScrollViewProps } from 'react-native';
import { useScrollPolicy, type ScrollPolicyProps } from '../hooks/useScrollPolicy';

// Preserve the native instance type for existing scrollTo/scrollToEnd refs.
export type SharedScrollView = ScrollView;
export const SharedScrollView = forwardRef<ScrollView, ScrollViewProps & ScrollPolicyProps>(function SharedScrollView(props, ref) {
  return <ScrollView {...useScrollPolicy(props)} ref={ref} />;
});

export default SharedScrollView;
