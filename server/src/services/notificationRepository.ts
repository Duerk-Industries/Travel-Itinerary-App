import { getCurrentDbProvider } from '../db';
import * as postgres from './notificationRepository.postgres';
import * as firebase from './notificationRepository.firebase';

export interface NotificationRepository {
  createNotification(notification: any): Promise<string>;
  createNotificationWithOutbox(notification: any, channels: Array<'push' | 'email'>): Promise<string>;
  enqueueOutbox(entries: any[]): Promise<void>;
  getPreferences(userIds: string[]): Promise<any[]>;
  isThreadMuted(userId: string, threadKey: string): Promise<boolean>;
  getUnreadCount(userId: string): Promise<number>;
  listNotifications(userId: string, options: { limit?: number; cursor?: string; unreadOnly?: boolean }): Promise<any[]>;
  markAsRead(userId: string, ids: string[] | 'all'): Promise<void>;
  upsertDevice(userId: string, device: any): Promise<void>;
  listDevices(userId: string): Promise<any[]>;
  deleteDevice(userId: string, deviceId: string): Promise<void>;
  getNotificationById(id: string): Promise<any | null>;
  getBlogTomorrowRecipients(tripId: string): Promise<string[]>;
  // Unlike listDevices (the public GET /devices response, deliberately scrubbed of the raw
  // token), this carries push_token_ciphertext — for internal delivery use only
  // (notificationOutboxWorker.ts's deliverPush). Mobile-only (ios/android): web never has an
  // Expo push token to deliver to.
  listActivePushDevicesForUser(userId: string): Promise<any[]>;
  incrementDeviceFailure(deviceId: string): Promise<void>;
  updatePreferences(userId: string, preferences: any[]): Promise<void>;
  claimOutboxBatch(leaseOwner: string, batchSize: number, leaseSeconds: number): Promise<any[]>;
  updateOutboxState(id: string, state: string, options?: { leaseOwner?: string; attemptCount?: number; nextAttemptAt?: Date; lastErrorCode?: string | null }): Promise<void>;
  pruneNotifications(retentionDays: number, maxPerRow: number): Promise<void>;
  /** Erasure: hard-deletes every device row (including the encrypted push token) for the user. */
  purgeDevicesForUser(userId: string): Promise<number>;
}

export const notificationRepository = (): NotificationRepository =>
  getCurrentDbProvider() === 'firebase' ? (firebase as unknown as NotificationRepository) : (postgres as unknown as NotificationRepository);
