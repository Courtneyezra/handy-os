/**
 * Upload one job file: ask for a signed URL, PUT the bytes there, then confirm the object exists.
 * The phone's bytes never go on the JSON command. A file already confirmed comes back as stored,
 * with nothing to PUT.
 */
import type {
  AddPaperRequest,
  HandymanPictureSlot,
  PreparePaperRequest,
  TeamPhotoUploadRequest,
} from '@handy-os/contracts';
import type { ApiClient } from '../api/client';
import { sha256Hex } from './photo';

export type UploadKind =
  | 'before'
  | 'after'
  | 'receipt'
  | 'signature'
  | 'price_photo'
  | 'extra_work_photo'
  | 'extra_work_video'
  | 'extra_work_voice';

export async function uploadJobFile(
  client: ApiClient,
  jobId: string,
  file: File,
  kind: UploadKind,
  taskId?: string,
) {
  const granted = await client.post(
    'jobFileUpload',
    { jobId },
    {
      kind,
      contentType: file.type.toLowerCase(),
      byteLength: file.size,
      sha256: await sha256Hex(file),
      ...(taskId ? { taskId } : {}),
    },
  );
  if (!('uploadUrl' in granted)) return granted;
  await client.put(granted.uploadUrl, file, granted.headers);
  return client.post('jobFileStored', { jobId, documentId: granted.documentId }, {});
}

/**
 * Upload a photo of one item in a home's inventory: the same three steps, on the landlord's own
 * route or Ben's. The returned document id goes with the item when it is added.
 */
export async function uploadItemPhoto(
  client: ApiClient,
  route: 'myHomePrepareItemPhoto' | 'deskHomePrepareItemPhoto',
  params: Record<string, string>,
  file: File,
): Promise<string> {
  const granted = await client.post(route, params, {
    contentType: file.type.toLowerCase(),
    byteLength: file.size,
    sha256: await sha256Hex(file),
  });
  await client.put(granted.url, file, granted.headers);
  return granted.documentId;
}

/**
 * File one of a home's certificates: the same three steps, then the date it runs out and whatever the
 * paper gives the rental database. Ben files for a landlord's home by `landlordId`; a landlord files
 * for their own, on their own routes.
 */
export async function uploadHomePaper(
  client: ApiClient,
  home: { landlordId?: string; propertyId: string },
  file: File,
  paper: Omit<AddPaperRequest, 'documentId'>,
) {
  const own = home.landlordId === undefined;
  const params: Record<string, string> = own
    ? { propertyId: home.propertyId }
    : { landlordId: home.landlordId!, propertyId: home.propertyId };
  const prepared = {
    contentType: file.type.toLowerCase() as PreparePaperRequest['contentType'],
    byteLength: file.size,
    sha256: await sha256Hex(file),
  };
  const granted = own
    ? await client.post('myPreparePaper', params, prepared)
    : await client.post('deskPreparePaper', params, prepared);
  await client.put(granted.url, file, granted.headers);
  const added = { ...paper, documentId: granted.documentId };
  return own ? client.post('myAddPaper', params, added) : client.post('deskAddPaper', params, added);
}

/**
 * Upload a handyman's quote-page photo as Ben: the same three steps as a job file, on the handyman's
 * own routes. The caller reads the handymen again once it is stored.
 */
export async function uploadHandymanPhoto(
  client: ApiClient,
  partyId: string,
  file: File,
  slot: HandymanPictureSlot = 'photo',
) {
  const granted = await client.post(
    'deskHandymanPhoto',
    { partyId },
    { contentType: file.type.toLowerCase(), byteLength: file.size, sha256: await sha256Hex(file) },
  );
  await client.put(granted.uploadUrl, file, granted.headers);
  return client.post(
    'deskHandymanPhotoStored',
    { partyId, documentId: granted.documentId },
    slot === 'photo' ? {} : { slot },
  );
}

/**
 * Upload one example of the business's work for the quote page's gallery: the same three steps, on
 * the showcase's routes. The caption is confirmed with the stored bytes; the gallery comes back.
 */
export async function uploadWorkExample(client: ApiClient, file: File, caption: string, real = false) {
  const granted = await client.post(
    'deskWorkExample',
    {},
    { contentType: file.type.toLowerCase(), byteLength: file.size, sha256: await sha256Hex(file) },
  );
  await client.put(granted.uploadUrl, file, granted.headers);
  return client.post(
    'deskWorkExampleStored',
    { documentId: granted.documentId },
    real ? { caption, real: true } : { caption },
  );
}

/**
 * Upload the quote page's hero photo: asked for like a gallery example, but confirmed as the hero
 * instead of added to the gallery. The showcase comes back.
 */
export async function uploadHeroImage(client: ApiClient, file: File) {
  const granted = await client.post(
    'deskWorkExample',
    {},
    { contentType: file.type.toLowerCase(), byteLength: file.size, sha256: await sha256Hex(file) },
  );
  await client.put(granted.uploadUrl, file, granted.headers);
  return client.post('deskHeroImage', {}, { documentId: granted.documentId });
}

/**
 * Upload one team member's photo for the price card's face strip: the same three steps, on the
 * team's routes. The first name and role are confirmed with the stored bytes; the showcase comes back.
 */
export async function uploadTeamMember(client: ApiClient, file: File, firstName: string, role: string) {
  const granted = await client.post(
    'deskTeamPhoto',
    {},
    {
      contentType: file.type.toLowerCase() as TeamPhotoUploadRequest['contentType'],
      byteLength: file.size,
      sha256: await sha256Hex(file),
    },
  );
  await client.put(granted.uploadUrl, file, granted.headers);
  return client.post('deskTeamMemberStored', { documentId: granted.documentId }, { firstName, role });
}

/** Upload one photo of a home visit: the same three steps, on the visit's routes. */
export async function uploadVisitPhoto(client: ApiClient, visitId: string, file: File) {
  const granted = await client.post(
    'handymanVisitPhoto',
    { visitId },
    { contentType: file.type.toLowerCase(), byteLength: file.size, sha256: await sha256Hex(file) },
  );
  if (!('uploadUrl' in granted)) return granted;
  await client.put(granted.uploadUrl, file, granted.headers);
  return client.post('handymanVisitPhotoStored', { visitId, documentId: granted.documentId }, {});
}

/** Upload one side of the handyman's Gas Safe card. The document id goes with the card when he sends it. */
export async function uploadGasCardPhoto(client: ApiClient, file: File): Promise<string> {
  const granted = await client.post(
    'handymanGasCardPhoto',
    {},
    { contentType: file.type.toLowerCase(), byteLength: file.size, sha256: await sha256Hex(file) },
  );
  await client.put(granted.uploadUrl, file, granted.headers);
  return granted.documentId;
}

/**
 * A still from the middle of a clip, as a photo, or null where the phone's browser cannot decode it.
 * It is the room's photo, and the photo of what the clip files, so a clip without one still files.
 */
export async function stillOfClip(file: File): Promise<File | null> {
  try {
    const url = URL.createObjectURL(file);
    try {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.src = url;
      await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => reject(new Error('the clip cannot be decoded'));
      });
      const seeked = new Promise<void>((resolve) => (video.onseeked = () => resolve()));
      video.currentTime = Number.isFinite(video.duration) ? Math.min(video.duration / 2, 5) : 0;
      await seeked;
      const scale = Math.min(1, 960 / (video.videoWidth || 960));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
      return blob && blob.size > 0 ? new File([blob], 'still.jpg', { type: 'image/jpeg' }) : null;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

/** Upload one clip of a room on a home visit, with a still of it where one can be taken, and say which room it is of. */
export async function uploadVisitVideo(client: ApiClient, visitId: string, checkId: string, file: File) {
  const still = await stillOfClip(file);
  const stillId = still ? (await uploadVisitPhoto(client, visitId, still)).documentId : undefined;
  const granted = await client.post(
    'handymanVisitVideo',
    { visitId },
    { contentType: file.type.toLowerCase(), byteLength: file.size, sha256: await sha256Hex(file) },
  );
  const stored =
    'uploadUrl' in granted
      ? await (async () => {
          await client.put(granted.uploadUrl, file, granted.headers);
          return client.post('handymanVisitVideoStored', { visitId, documentId: granted.documentId }, {});
        })()
      : granted;
  await client.post(
    'handymanVisitCheckVideo',
    { visitId, checkId },
    { videoId: stored.documentId, ...(stillId ? { stillId } : {}) },
  );
}
