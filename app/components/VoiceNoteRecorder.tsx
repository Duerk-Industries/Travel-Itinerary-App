import IconText from './IconText';
import React from 'react';
import { TouchableOpacity } from 'react-native';
import { useVoiceRecording, type RecordedVoiceNote } from '../hooks/useVoiceRecording';

type Props = {
  disabled?: boolean;
  processingLabel?: string;
  label?: string;
  onRecorded: (recording: RecordedVoiceNote) => Promise<void> | void;
  onError?: (message: string) => void;
  style?: any;
  activeStyle?: any;
  textStyle?: any;
  testID?: string;
};

const VoiceNoteRecorder: React.FC<Props> = ({
  disabled = false,
  processingLabel = 'Processing…',
  label,
  onRecorded,
  onError,
  style,
  activeStyle,
  textStyle,
  testID = 'blog-record-voice-note',
}) => {
  const { state, toggle } = useVoiceRecording({
    onRecorded, onError, permissionMessage: 'Microphone access is needed to record a voice note.',
  });

  return (
    <TouchableOpacity
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={state === 'recording' ? 'Stop recording' : label ?? 'Record a voice note'}
      disabled={disabled || state === 'processing' || state === 'starting'}
      onPress={toggle}
      style={[style, state === 'recording' ? activeStyle : null]}
    >
      <IconText style={textStyle}>
        {state === 'recording' ? '● Stop' : state === 'processing' ? processingLabel : state === 'starting' ? 'Opening microphone…' : '🎙 ' + (label ?? 'Record')}
      </IconText>
    </TouchableOpacity>
  );
};

export default VoiceNoteRecorder;
