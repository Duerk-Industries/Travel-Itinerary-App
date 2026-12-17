import React, { forwardRef, type RefAttributes } from 'react';
import { FlatList, type FlatListProps } from 'react-native';
import { useScrollPolicy, type ScrollPolicyProps } from '../hooks/useScrollPolicy';

export type SharedFlatList<T> = FlatList<T>;
export const SharedFlatList = forwardRef(function SharedFlatList<T>(
  { scrollPolicy, ...props }: FlatListProps<T> & ScrollPolicyProps,
  ref: React.ForwardedRef<FlatList<T>>,
) {
  const scrollProps = useScrollPolicy({ ...props, scrollPolicy });
  return <FlatList {...props} {...scrollProps} ref={ref} />;
}) as <T>(props: FlatListProps<T> & ScrollPolicyProps & RefAttributes<FlatList<T>>) => React.ReactElement;

export default SharedFlatList;
