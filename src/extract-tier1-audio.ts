import {
  aliases, asRecord, cover, creator, distinctAlbumTitle, providerJson, records,
  searchUrl, text, year,
  type Candidate, type ExtractSourceMeta, type RawUpstreamCaptureHandler,
} from './catalog.ts';
import { normalizeCoverUrl } from './html-utils.ts';
import { isRateLimitError, mapMusicBrainzRecording, sleepAbortable } from './musicbrainz-helpers.ts';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export async function t1Apple(s: ExtractSourceMeta, signal: AbortSignal, onRaw?: RawUpstreamCaptureHandler): Promise<Candidate | null> {
  const isSong = s.namespace === 'applemusic' && s.externalId.startsWith('song/');
  const lookupId = isSong ? s.externalId.slice(5) : s.externalId;
  const data = asRecord(await providerJson(searchUrl('https://itunes.apple.com/lookup', { id: lookupId }), signal, undefined, onRaw));
  const item = records(data.results)[0];
  if (!item) return null;
  const title = text(isSong ? (item.trackName || item.collectionName) : (item.collectionName || item.trackName));
  if (!title) return null;
  const art = cover(item.artworkUrl600 || item.artworkUrl100 || item.artworkUrl60, ['.mzstatic.com']);
  const isPod = s.namespace === 'applepodcasts';
  const albumTitle = isSong ? distinctAlbumTitle(title, item.collectionName) : undefined;
  return {
    namespace: s.namespace,
    externalId: s.externalId,
    title,
    altTitles: aliases([[undefined, title]]),
    mediaType: 'audio',
    subtype: isPod ? 'podcast' : (isSong ? 'single' : 'album'),
    creator: creator([item.artistName]),
    ...(albumTitle ? { albumTitle } : {}),
    releaseYear: year(item.releaseDate),
    coverUrl: art?.replace(/\d+x\d+bb\.(jpg|png|webp)(?=$|\?)/i, '600x600bb.jpg'),
    coverFallbackUrl: art,
    canonicalUrl: s.canonicalUrl,
    isNsfw: isPod ? item.collectionExplicitness === 'explicit' : false,
  };
}

async function fetchMbJson(url: URL, signal: AbortSignal, onRaw?: RawUpstreamCaptureHandler): Promise<Record<string, unknown>> {
  const init = { headers: { 'user-agent': 'touched.page/1.0 (+https://touched.page)' } };
  try {
    return asRecord(await providerJson(url, signal, init, onRaw));
  } catch (error) {
    if (!isRateLimitError(error) || signal.aborted) throw error;
    await sleepAbortable(1100, signal);
    return asRecord(await providerJson(url, signal, init, onRaw));
  }
}

export async function t1MusicBrainz(s: ExtractSourceMeta, signal: AbortSignal, onRaw?: RawUpstreamCaptureHandler): Promise<Candidate | null> {
  if (s.externalId.startsWith('recording/')) {
    const mbid = s.externalId.slice('recording/'.length);
    const data = await fetchMbJson(searchUrl(`https://musicbrainz.org/ws/2/recording/${mbid}`, {
      fmt: 'json', inc: 'artist-credits+releases+release-groups',
    }), signal, onRaw);
    return mapMusicBrainzRecording(data, mbid);
  }
  const isRel = s.canonicalUrl.includes('/release/');
  const kind = isRel ? 'release' : 'release-group';
  const data = await fetchMbJson(searchUrl(`https://musicbrainz.org/ws/2/${kind}/${s.externalId}`, {
    fmt: 'json', inc: 'artist-credits',
  }), signal, onRaw);
  const title = text(data.title);
  if (!title) return null;
  const credits = records(data['artist-credit']).map(ac => ac.name || asRecord(ac.artist).name);
  return {
    namespace: 'musicbrainz',
    externalId: s.externalId,
    title,
    altTitles: aliases([[undefined, title]]),
    mediaType: 'audio',
    subtype: 'album',
    creator: creator(credits),
    releaseYear: year(data['first-release-date'] || data.date),
    coverUrl: `https://coverartarchive.org/${kind}/${s.externalId}/front-500`,
    canonicalUrl: s.canonicalUrl,
    isNsfw: false,
  };
}

export async function t1Netease(s: ExtractSourceMeta, signal: AbortSignal, onRaw?: RawUpstreamCaptureHandler): Promise<Candidate | null> {
  if (!s.externalId.startsWith('song/')) return null;
  const songId = s.externalId.slice('song/'.length);
  if (!/^\d+$/.test(songId)) return null;
  const data = asRecord(await providerJson(searchUrl('https://music.163.com/api/song/detail/', {
    id: songId, ids: `[${songId}]`,
  }), signal, { headers: { 'user-agent': BROWSER_UA, referer: 'https://music.163.com/' } }, onRaw));
  const song = records(data.songs)[0];
  const title = text(song?.name);
  if (!song || !title) return null;
  const album = asRecord(song.album);
  const albumTitle = distinctAlbumTitle(title, album.name);
  const pubMs = typeof album.publishTime === 'number' && album.publishTime > 0 ? album.publishTime : NaN;
  const releaseYear = Number.isFinite(pubMs) ? year(new Date(pubMs).getUTCFullYear()) : undefined;
  const aliasList = Array.isArray(song.alias) ? song.alias.map((a): [undefined, string] => [undefined, text(a)]) : [];
  return {
    namespace: 'netease',
    externalId: s.externalId,
    title,
    altTitles: aliases([[undefined, title], ...aliasList]),
    mediaType: 'audio',
    subtype: 'single',
    creator: creator(records(song.artists).map(a => a.name)),
    ...(albumTitle ? { albumTitle } : {}),
    releaseYear,
    coverUrl: cover(album.picUrl, ['.music.126.net']),
    canonicalUrl: s.canonicalUrl,
    isNsfw: false,
  };
}

export async function t1Oembed(s: ExtractSourceMeta, signal: AbortSignal, onRaw?: RawUpstreamCaptureHandler): Promise<Candidate | null> {
  const endpoint = s.namespace === 'spotify'
    ? searchUrl('https://open.spotify.com/oembed', { url: s.canonicalUrl })
    : searchUrl('https://www.youtube.com/oembed', { url: s.canonicalUrl, format: 'json' });
  const data = asRecord(await providerJson(endpoint, signal, undefined, onRaw));
  const title = text(data.title);
  if (!title) return null;
  return {
    namespace: s.namespace,
    externalId: s.externalId,
    title,
    altTitles: aliases([[undefined, title]]),
    mediaType: 'audio',
    subtype: s.subtypeHint,
    creator: text(data.author_name, 200) || undefined,
    coverUrl: normalizeCoverUrl(typeof data.thumbnail_url === 'string' ? data.thumbnail_url : undefined),
    canonicalUrl: s.canonicalUrl,
    isNsfw: false,
  };
}
