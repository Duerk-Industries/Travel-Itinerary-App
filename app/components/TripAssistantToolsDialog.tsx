import React, { useMemo } from 'react';
import { Text, TouchableOpacity } from 'react-native';
import DialogShell from './DialogShell';
import DailyTripReview from './DailyTripReview';
import { AskAssistantPanel, TripAssistantsNotice } from '../tabs/agentAccess';
import type { PromptTrip } from '../utils/connectedAssistantPrompt';

export type TripAssistantTool = 'access' | 'assistant' | 'daily';
type Props = {
  tool: TripAssistantTool | null;
  trip: PromptTrip;
  backendUrl: string;
  headers: Record<string, string>;
  styles: React.ComponentProps<typeof DialogShell>['styles'];
  onClose: () => void;
  onOpenDraft: (draftId: string) => void;
};

export default function TripAssistantToolsDialog({ tool, trip, backendUrl, headers, styles, onClose, onOpenDraft }: Props) {
  const api = useMemo(() => ({ backendUrl, headers }), [backendUrl, headers]);
  if (!tool) return null;
  return <DialogShell visible title={tool === 'access' ? 'AI assistants that can read this trip' : tool === 'assistant' ? 'Ask about this trip' : 'Daily trip review'} styles={styles} onClose={onClose} testID={`itinerary-${tool}-dialog`}>
    {tool === 'access' ? <TripAssistantsNotice backendUrl={backendUrl} headers={headers} styles={styles} tripId={trip.id} />
      : tool === 'assistant' ? <AskAssistantPanel backendUrl={backendUrl} headers={headers} styles={styles} trip={trip} />
      : <DailyTripReview api={api} tripId={trip.id} onOpenDraft={onOpenDraft} />}
    <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close trip assistant popup" style={styles.button} onPress={onClose}><Text style={styles.buttonText}>Close</Text></TouchableOpacity>
  </DialogShell>;
}
