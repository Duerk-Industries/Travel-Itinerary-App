import { OfflineEntryRefused, enqueueOfflineBlogEntry, flushOfflineBlogEntries, listOfflineBlogEntries } from '../utils/blogOfflineQueue';
import { removeAsync } from '../utils/persistentStorage';

describe('blogOfflineQueue', () => {
  const accountId = 'offline-user';
  const tripId = 'offline-trip';
  const key = `wanderbunnies.blog-offline.v1:${accountId}:${tripId}`;
  beforeEach(async () => { await removeAsync(key); });
  afterEach(async () => { await removeAsync(key); });

  it('keeps prose account/trip scoped and removes only confirmed sends', async () => {
    await enqueueOfflineBlogEntry({ accountId, tripId, dayDate: '2027-04-02', body: '<p>Rainy market</p>' }, 2, 7);
    await enqueueOfflineBlogEntry({ accountId, tripId, dayDate: '2027-04-03', body: '<p>Train day</p>' }, 2, 7);
    expect(await listOfflineBlogEntries(accountId, tripId)).toHaveLength(2);
    const send = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));
    const result = await flushOfflineBlogEntries(accountId, tripId, send);
    expect(result.sent).toBe(1);
    expect(result.remaining).toHaveLength(1);
    expect(result.remaining[0].attempts).toBe(1);
  });

  it('keeps a reviewed fact draft in the queue once under a stable mutation key', async () => {
    const journalDetails = {recap:true,facts:[{sourceId:'source-1',kind:'activity' as const,label:'Reviewed place'}]};
    const draft = { accountId,tripId,dayDate:'2027-04-02',body:'Draft',journalDetails };
    await enqueueOfflineBlogEntry(draft,2,7,'stable-note-key');
    await enqueueOfflineBlogEntry(draft,2,7,'stable-note-key');
    expect(await listOfflineBlogEntries(accountId,tripId)).toMatchObject([{id:'stable-note-key',journalDetails}]);
  });

  it('preserves entries added while another entry is being sent', async () => {
    const draft = { accountId,tripId,dayDate:'2027-04-02',body:'Draft' };
    await enqueueOfflineBlogEntry(draft);
    const result = await flushOfflineBlogEntries(accountId,tripId,async () => {
      await enqueueOfflineBlogEntry({...draft,body:'Written during send'});
    });
    expect(result.sent).toBe(1);
    expect(result.remaining).toMatchObject([{body:'Written during send'}]);
  });

  it('does not let one refused entry hold back the entries after it', async () => {
    const draft = { accountId,tripId,dayDate:'2027-04-02',body:'Refused' };
    await enqueueOfflineBlogEntry(draft);
    await enqueueOfflineBlogEntry({...draft,body:'Fine'});
    const result = await flushOfflineBlogEntries(accountId,tripId,async entry => {
      if (entry.body === 'Refused') throw new OfflineEntryRefused();
    });
    expect(result).toMatchObject({sent:1,remaining:[{body:'Refused',attempts:1}]});
  });

  it('enforces its finite local queue cap', async () => {
    await enqueueOfflineBlogEntry({ accountId, tripId, dayDate: '2027-04-02', body: 'One' }, 1, 7);
    await expect(enqueueOfflineBlogEntry({ accountId, tripId, dayDate: '2027-04-03', body: 'Two' }, 1, 7)).rejects.toThrow('Offline queue is full');
  });
});
