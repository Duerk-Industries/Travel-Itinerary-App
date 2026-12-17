import React from 'react';
import { type ScrollViewProps } from 'react-native';
import { SharedScrollView as ScrollView } from './SharedScrollView';

type HorizontalTableScrollProps = Omit<ScrollViewProps, 'horizontal'>;

const HorizontalTableScroll = ({ children, ...props }: HorizontalTableScrollProps) => (
  <ScrollView scrollPolicy="table"
    {...props}
    horizontal
  >
    {children}
  </ScrollView>
);

export default HorizontalTableScroll;
