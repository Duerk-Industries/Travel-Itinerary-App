import React from 'react';

/** Test double for react-native's FlatList: renders the header and every row, like a list with no virtualization. */
export const MockFlatList = ({ data, renderItem, keyExtractor, ListHeaderComponent, ...props }: any) => {
  const header = typeof ListHeaderComponent === 'function' ? React.createElement(ListHeaderComponent) : ListHeaderComponent ?? null;
  const rows = (data ?? []).map((item: unknown, index: number) =>
    React.createElement(React.Fragment, { key: keyExtractor ? keyExtractor(item, index) : String(index) }, renderItem({ item, index })));
  return React.createElement('FlatList', props, header, ...rows);
};
