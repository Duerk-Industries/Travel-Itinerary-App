import { Platform } from 'react-native';
import { discardPendingBlogPhotos, loadJournalDraft, loadPendingBlogPhotos, persistPendingBlogPhotos, removeJournalDraft, reopenPendingBlogPhotos, saveJournalDraft } from '../utils/blogJournalDraft';
import { writeAsyncOrThrow } from '../utils/persistentStorage';

const mockFiles = new Map<string, number>();
jest.mock('expo-file-system', () => ({
  Paths: { document:'documents' },
  Directory: class {
    readonly uri: string;
    constructor(...parts:string[]) { this.uri = parts.join('/'); }
    create() {}
    get exists() { return [...mockFiles.keys()].some(path => path.startsWith(this.uri + '/')); }
    delete() { for (const path of mockFiles.keys()) if (path.startsWith(this.uri + '/')) mockFiles.delete(path); }
  },
  File: class {
    readonly uri: string;
    constructor(parent:string|{uri:string},name?:string) { this.uri = typeof parent === 'string' ? parent : parent.uri + '/' + name; }
    get exists() { return mockFiles.has(this.uri); }
    get size() { return mockFiles.get(this.uri); }
    copy(destination:{uri:string}) { mockFiles.set(destination.uri,this.size!); }
  },
}));

describe('journal drafts', () => {
  const scope = ['traveler','trip'] as const;
  const audience = {audience:'travelers' as const,audienceListIds:[]};
  const originalFetch = global.fetch;
  const originalOs = Platform.OS;
  afterEach(async () => {
    await removeJournalDraft(...scope);
    await discardPendingBlogPhotos(...scope);
    Object.defineProperty(Platform,'OS',{value:originalOs,configurable:true});
    global.fetch = originalFetch;
    mockFiles.clear();
  });

  it('restores the note and reviewed facts only in the original trip and account', async () => {
    const draft = { dayDate:'2026-12-23',body:'My draft',tags:'coast',audience,
      journalDetails:{facts:[],recap:true},idempotencyKey:'same-note-key' };
    await saveJournalDraft(...scope,draft);
    expect(await loadJournalDraft(...scope)).toEqual(draft);
    expect(await loadJournalDraft('another','trip')).toBeNull();
    expect(await loadJournalDraft('traveler','different-trip')).toBeNull();
  });

  it('keeps a separate draft for each day, and still opens one saved before days had their own', async () => {
    const draft = (dayDate: string, body: string) => ({ dayDate, body, tags:'', audience, journalDetails:{facts:[],recap:false}, idempotencyKey:body });
    await saveJournalDraft(...scope, draft('2026-12-23','Old app'));
    await saveJournalDraft(...scope, draft('2026-12-24','Christmas Eve'), '2026-12-24');
    expect((await loadJournalDraft(...scope, '2026-12-23'))?.body).toBe('Old app');
    expect((await loadJournalDraft(...scope, '2026-12-24'))?.body).toBe('Christmas Eve');
    expect(await loadJournalDraft(...scope, '2026-12-25')).toBeNull();
    // Discarding one day's draft leaves the others.
    await removeJournalDraft(...scope, '2026-12-24');
    expect(await loadJournalDraft(...scope, '2026-12-24')).toBeNull();
    expect((await loadJournalDraft(...scope, '2026-12-23'))?.body).toBe('Old app');
    await removeJournalDraft(...scope, '2026-12-23');
    expect(await loadJournalDraft(...scope)).toBeNull();
  });

  it('copies a native photo before upload and can reopen it after the picker cache is removed', async () => {
    Object.defineProperty(Platform,'OS',{value:'ios',configurable:true});
    mockFiles.set('file://picker/photo',5);
    const file = {blob:new Blob(['photo']),capturedLat:44.1,capturedLng:-68.2,previewUri:'file://picker/photo',uploadKey:'stable-photo-key',size:5,mimeType:'image/jpeg'};
    await persistPendingBlogPhotos(...scope,[{file,dayDate:'2026-12-23'}],audience,['coast'],{newByDay:{'2026-12-23':'By the sea'}});
    mockFiles.delete('file://picker/photo');
    global.fetch = jest.fn(async () => ({blob:async () => new Blob(['photo'])} as Response));
    expect(await loadPendingBlogPhotos('another','trip')).toBeNull();
    const recovered = await reopenPendingBlogPhotos(...scope);
    expect(recovered).toMatchObject({audience,tags:['coast'],mosaics:{newByDay:{'2026-12-23':'By the sea'}},files:[{uploadKey:'stable-photo-key',dayDate:'2026-12-23',size:5,capturedLat:44.1,capturedLng:-68.2}]});
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe('documents/blog-upload-drafts/traveler/trip/stable-photo-key');
    // iOS gives the app a new folder on every update, so the saved path is out of date but the file is there.
    const stored = await loadPendingBlogPhotos(...scope);
    await writeAsyncOrThrow('wanderbunnies.blog-offline.v1:traveler:trip:photos',
      JSON.stringify(stored).replace('documents/','old-container/documents/'));
    expect((await reopenPendingBlogPhotos(...scope))?.files[0].previewUri).toBe('documents/blog-upload-drafts/traveler/trip/stable-photo-key');
    await discardPendingBlogPhotos(...scope);
    expect(await loadPendingBlogPhotos(...scope)).toBeNull();
    expect(mockFiles.size).toBe(0);
  });
});

