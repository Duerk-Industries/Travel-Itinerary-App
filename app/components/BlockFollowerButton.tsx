// "Block" beside a follower, with a confirmation. Used for blog followers (Account → Privacy) and for
// a trip's followers (Share Trip). The caller hides it while blocking is switched off.
import React, { useState } from 'react';
import { Text, TouchableOpacity } from 'react-native';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import ConfirmDialog from './ConfirmDialog';
import { blockPerson } from '../tabs/safety';

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  person: string | { handle: string };
  name: string;
  styles: Record<string, any>;
  buttonStyle?: any;
  textStyle?: any;
  testID?: string;
  onBlocked: () => void;
};

const BlockFollowerButton: React.FC<Props> = ({ backendUrl, headers, person, name, styles, buttonStyle, textStyle, testID, onBlocked }) => {
  const theme = useStyleTheme();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const block = async () => {
    setBusy(true);
    setError(null);
    try {
      await blockPerson(backendUrl, headers, person);
      setAsking(false);
      onBlocked();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to block this person');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <TouchableOpacity testID={testID} accessibilityRole="button" accessibilityLabel={`Block ${name}`} style={buttonStyle}
        onPress={() => { setError(null); setAsking(true); }}>
        <Text style={textStyle ?? themeStyle('components_BlogFollowsSection_4', {}, theme)}>Block</Text>
      </TouchableOpacity>
      <ConfirmDialog
        visible={asking}
        useNativeModal
        title={`Block ${name}?`}
        message="They stop following you and your trips and can't follow you again, and you no longer see each other's posts. They aren't told. Trips you both travel on stay shared, and anyone can still read a public blog while signed out. You can unblock them in Account → Privacy."
        confirmLabel="Block"
        busyLabel="Blocking…"
        busy={busy}
        errorMessage={error}
        onConfirm={() => { void block(); }}
        onCancel={() => setAsking(false)}
        styles={styles}
        testID={testID ? `${testID}-dialog` : undefined}
      />
    </>
  );
};

export default BlockFollowerButton;
