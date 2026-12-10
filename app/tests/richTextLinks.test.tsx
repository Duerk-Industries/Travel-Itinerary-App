/** @jest-environment jsdom */
/// <reference types="jest" />
import React from 'react';
import { Linking, Text } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { renderRichTextBlocks, safeLinkUrl } from '../utils/richText';

const styles = { base: {}, bold: {}, italic: {}, link: { color: 'blue' } };
const renderText = (markdown: string) => render(<Text>{renderRichTextBlocks(markdown, styles)}</Text>);

describe('safeLinkUrl', () => {
  it.each([
    ['https://www.louvre.fr', 'https://www.louvre.fr/'],
    ['http://example.com/a?b=1', 'http://example.com/a?b=1'],
    ['  HTTPS://Example.com  ', 'https://example.com/'],
  ])('keeps the web link %s', (raw, expected) => {
    expect(safeLinkUrl(raw)).toBe(expected);
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'wanderbunnies://trip/1',
    'intent://scan#Intent;scheme=zxing;end',
    'file:///etc/passwd',
    'mailto:someone@example.com',
    '/relative/path',
    '//evil.example.com',
    'https//missing-colon',
    '',
  ])('rejects %s', (raw) => {
    expect(safeLinkUrl(raw)).toBeNull();
  });
});

describe('renderRichTextBlocks links', () => {
  beforeEach(() => { (Linking.openURL as jest.Mock).mockClear?.(); });
  afterEach(() => jest.restoreAllMocks());

  it('opens a web link when pressed', () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const view = renderText('See [the Louvre](https://www.louvre.fr).');
    fireEvent.press(view.getByText('the Louvre'));
    expect(open).toHaveBeenCalledWith('https://www.louvre.fr/');
  });

  it('shows an unsafe link as plain text that opens nothing', () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const view = renderText('Click [here](javascript:alert(1)) now');
    const label = view.getByText('here');
    expect(label.props.onPress).toBeUndefined();
    fireEvent.press(label);
    expect(open).not.toHaveBeenCalled();
  });

  it('renders HTML in text literally', () => {
    const view = renderText('<img src=x onerror=alert(1)>');
    expect(view.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
  });
});
