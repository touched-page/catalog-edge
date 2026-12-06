import assert from 'node:assert/strict';
import { test } from 'node:test';
import { creator } from '../src/catalog.ts';
import { cleanCreatorName } from '../src/html-utils.ts';
import { cleanSpotifyTitle, extractSpotifyHtmlDetails } from '../src/spotify-meta.ts';
import { extractMetaTags } from '../src/html-utils.ts';
import worker from '../src/index.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const TEST_API_KEY = 'test-wave62-key';

function setup(t, upstream) {
  const calls = [], pending = [], cache = new Map();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = new URL(url);
    calls.push({ url: u, init });
    return upstream(u, init);
  });
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      default: {
        match: async key => cache.get(key)?.clone(),
        put: async (key, response) => { cache.set(key, response.clone()); },
      },
    },
  });
  t.after(() => {
    if (previousCaches) Object.defineProperty(globalThis, 'caches', previousCaches);
    else delete globalThis.caches;
  });
  const call = async (path, { origin = SITE, env = {} } = {}) => {
    const mergedEnv = { CATALOG_EDGE_API_KEYS: TEST_API_KEY, ...env };
    const res = await worker.fetch(new Request(BASE + path, {
      method: 'GET',
      headers: { origin, authorization: `Bearer ${TEST_API_KEY}` },
    }), mergedEnv, { waitUntil: promise => { pending.push(promise); } });
    await Promise.all(pending.splice(0));
    return res;
  };
  return { call, calls, cache };
}

test('Wave 62: cleanSpotifyTitle & global anti-URL creator sanitizer', () => {
  assert.equal(cleanSpotifyTitle('Listen to One Last Kiss - Album by Hikaru Utada | Spotify'), 'One Last Kiss');
  assert.equal(cleanSpotifyTitle('One Last Kiss - Song, Lyrics, and Music Video by Hikaru Utada | Spotify'), 'One Last Kiss');
  assert.equal(cleanSpotifyTitle('The Joe Rogan Experience | Listen to the Podcast on Spotify'), 'The Joe Rogan Experience');
  assert.equal(cleanSpotifyTitle('Listen to Your Heart - Song by Roxette | Spotify'), 'Listen to Your Heart');
  assert.equal(cleanSpotifyTitle('Listen to Your Heart'), 'Listen to Your Heart');
  assert.equal(cleanSpotifyTitle('Spotify – Web Player'), '');
  assert.equal(cleanSpotifyTitle('Spotify - Web Player: Music for everyone'), '');

  for (const bad of [
    'https://open.spotify.com/artist/7lbSsjYACZHn1MSDXPxNF2',
    'http://example.com/person/1',
    '//open.spotify.com/artist/7lbSsjYACZHn1MSDXPxNF2',
    'www.example.com/foo',
    'open.spotify.com/artist/123',
    'safe',
    'unknown',
  ]) {
    assert.equal(cleanCreatorName(bad), undefined, `expected ${bad} to be rejected`);
    assert.equal(creator([bad]), undefined, `expected creator([${bad}]) to be undefined`);
  }

  for (const good of ['J.K. Rowling', 'Dr. Dre', '周杰伦', 'Hikaru Utada', 'AC/DC']) {
    assert.equal(cleanCreatorName(good), good, `expected ${good} to be preserved`);
  }
  assert.equal(
    creator(['https://open.spotify.com/artist/1', 'J.K. Rowling', 'www.example.com/a', 'Dr. Dre']),
    'J.K. Rowling, Dr. Dre',
  );
});

test('Wave 62: Spotify Tier 1 oEmbed + canonical HTML enrichment for Track, Album, Show, and multi-artist', async t => {
  const { call, calls } = setup(t, (url) => {
    if (url.hostname === 'open.spotify.com' && url.pathname === '/oembed') {
      const target = url.searchParams.get('url') ?? '';
      if (target.includes('/track/5RhWszHMSKzb7KiXk4Ae0M')) {
        return Response.json({ title: 'One Last Kiss', thumbnail_url: 'https://i.scdn.co/image/oembed-track-300' });
      }
      if (target.includes('/track/multi123')) {
        return Response.json({ title: 'Beautiful World', thumbnail_url: 'https://i.scdn.co/image/oembed-bw-300' });
      }
      if (target.includes('/album/7zZ3KwEGtfIyMf0C2IJqdm')) {
        return Response.json({ title: 'One Last Kiss', thumbnail_url: 'https://i.scdn.co/image/oembed-album-300' });
      }
      if (target.includes('/show/4rOoJ6Egrf8K2IrywzwOMk')) {
        return Response.json({ title: 'The Joe Rogan Experience', thumbnail_url: 'https://i.scdn.co/image/oembed-show-300' });
      }
    }
    if (url.hostname === 'open.spotify.com' && url.pathname === '/track/5RhWszHMSKzb7KiXk4Ae0M') {
      return new Response(`<!doctype html><html><head>
        <title>One Last Kiss - Song, Lyrics, and Music Video by Hikaru Utada | Spotify</title>
        <meta property="og:title" content="One Last Kiss"/>
        <meta property="og:description" content="Hikaru Utada · One Last Kiss · Song · 2021"/>
        <meta name="music:release_date" content="2021-03-09"/>
        <meta name="music:musician" content="https://open.spotify.com/artist/7lbSsjYACZHn1MSDXPxNF2"/>
        <meta name="music:musician_description" content="Hikaru Utada"/>
        <meta name="description" content="Listen to One Last Kiss on Spotify. Song · Hikaru Utada · 2021"/>
        <meta property="og:image" content="https://i.scdn.co/image/ab67616d0000b2735d998a6de7354d31ce48941b"/>
      </head></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    if (url.hostname === 'open.spotify.com' && url.pathname === '/track/multi123') {
      return new Response(`<html><head>
        <meta name="music:musician_description" content="Hikaru Utada"/>
        <meta name="music:musician_description" content="Kenshi Yonezu"/>
        <meta property="og:description" content="Hikaru Utada · HEART STATION · Song · 2008"/>
      </head></html>`);
    }
    if (url.hostname === 'open.spotify.com' && url.pathname === '/album/7zZ3KwEGtfIyMf0C2IJqdm') {
      return new Response(`<!doctype html><html><head>
        <title>Listen to One Last Kiss - Album by Hikaru Utada | Spotify</title>
        <meta property="og:title" content="Listen to One Last Kiss - Album by Hikaru Utada | Spotify"/>
        <meta property="og:description" content="Hikaru Utada · Album · 2007 · 8 songs"/>
        <meta name="description" content="Listen to One Last Kiss on Spotify. Hikaru Utada · Album · 2007 · 8 songs."/>
        <meta name="music:musician" content="https://open.spotify.com/artist/7lbSsjYACZHn1MSDXPxNF2"/>
        <meta name="music:release_date" content="2007-01-01"/>
        <meta property="og:image" content="https://i.scdn.co/image/album-640"/>
      </head></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    if (url.hostname === 'open.spotify.com' && url.pathname === '/show/4rOoJ6Egrf8K2IrywzwOMk') {
      return new Response(`<!doctype html><html><head>
        <meta property="og:title" content="The Joe Rogan Experience"/>
        <meta property="og:description" content="Podcast · Joe Rogan · The official podcast of comedian Joe Rogan."/>
      </head></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    throw new Error('unexpected ' + url.href);
  });

  const track = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/track/5RhWszHMSKzb7KiXk4Ae0M'))).json();
  assert.equal(track.ok, true);
  assert.equal(track.tier, 1);
  assert.equal(track.candidate.title, 'One Last Kiss');
  assert.equal(track.candidate.creator, 'Hikaru Utada');
  assert.equal(track.candidate.releaseYear, 2021);
  assert.equal(track.candidate.subtype, 'single');
  assert.equal(track.candidate.albumTitle, undefined);
  assert.equal(track.candidate.coverUrl, 'https://i.scdn.co/image/ab67616d0000b2735d998a6de7354d31ce48941b');
  assert.equal(track.candidate.coverFallbackUrl, 'https://i.scdn.co/image/oembed-track-300');
  assert.equal(calls[1].init.headers.get('accept-language'), 'en-US,en;q=0.9');

  const multi = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/track/multi123'))).json();
  assert.equal(multi.ok, true);
  assert.equal(multi.candidate.creator, 'Hikaru Utada, Kenshi Yonezu');
  assert.equal(multi.candidate.albumTitle, 'HEART STATION');
  assert.equal(multi.candidate.releaseYear, 2008);

  const album = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/album/7zZ3KwEGtfIyMf0C2IJqdm'))).json();
  assert.equal(album.ok, true);
  assert.equal(album.tier, 1);
  assert.equal(album.candidate.title, 'One Last Kiss');
  assert.equal(album.candidate.creator, 'Hikaru Utada');
  assert.equal(album.candidate.releaseYear, 2007);
  assert.equal(album.candidate.subtype, 'album');
  assert.equal(album.candidate.coverUrl, 'https://i.scdn.co/image/album-640');

  const show = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/show/4rOoJ6Egrf8K2IrywzwOMk'))).json();
  assert.equal(show.ok, true);
  assert.equal(show.tier, 1);
  assert.equal(show.candidate.title, 'The Joe Rogan Experience');
  assert.equal(show.candidate.creator, 'Joe Rogan');
  assert.equal(show.candidate.subtype, 'podcast');
});

test('Wave 62: Spotify Tier 1 falls back to /embed/__NEXT_DATA__ when canonical page returns SPA shell', async t => {
  const { call } = setup(t, (url) => {
    if (url.hostname === 'open.spotify.com' && url.pathname === '/oembed') {
      const target = url.searchParams.get('url') ?? '';
      return Response.json({
        title: target.includes('/album/') ? 'One Last Kiss' : 'One Last Kiss',
        thumbnail_url: 'https://i.scdn.co/image/oembed-fallback',
      });
    }
    if (url.pathname === '/track/5RhWszHMSKzb7KiXk4Ae0M' || url.pathname === '/track/noArtists1' || url.pathname === '/album/7zZ3KwEGtfIyMf0C2IJqdm') {
      return new Response('<html><head><title>Spotify – Web Player</title></head><body><div id="main"></div></body></html>');
    }
    if (url.pathname === '/embed/track/5RhWszHMSKzb7KiXk4Ae0M') {
      const next = {
        props: { pageProps: { state: { data: { entity: {
          type: 'track', name: 'One Last Kiss', subtitle: 'Do Not Use Track Subtitle',
          artists: [{ name: 'Hikaru Utada' }], releaseDate: { isoString: '2021-03-09T00:00:00Z' },
        } } } } },
      };
      return new Response(`<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(next)}</script></html>`);
    }
    if (url.pathname === '/embed/track/noArtists1') {
      const next = {
        props: { pageProps: { state: { data: { entity: {
          type: 'track', name: 'One Last Kiss', subtitle: 'Album Title Should Not Be Creator',
          artists: [],
        } } } } },
      };
      return new Response(`<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(next)}</script></html>`);
    }
    if (url.pathname === '/embed/album/7zZ3KwEGtfIyMf0C2IJqdm') {
      const next = {
        props: { pageProps: { state: { data: { entity: {
          type: 'album', name: 'One Last Kiss', subtitle: 'Hikaru Utada',
          releaseDate: { isoString: '2007-01-01T00:00:00Z' },
        } } } } },
      };
      return new Response(`<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(next)}</script></html>`);
    }
    throw new Error('unexpected ' + url.href);
  });

  const track = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/track/5RhWszHMSKzb7KiXk4Ae0M'))).json();
  assert.equal(track.ok, true);
  assert.equal(track.tier, 1);
  assert.equal(track.candidate.creator, 'Hikaru Utada');
  assert.equal(track.candidate.releaseYear, 2021);
  assert.equal(track.candidate.coverUrl, 'https://i.scdn.co/image/oembed-fallback');

  const noArtistsTrack = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/track/noArtists1'))).json();
  assert.equal(noArtistsTrack.ok, true);
  assert.equal(noArtistsTrack.candidate.creator, undefined);

  const album = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/album/7zZ3KwEGtfIyMf0C2IJqdm'))).json();
  assert.equal(album.ok, true);
  assert.equal(album.candidate.creator, 'Hikaru Utada');
  assert.equal(album.candidate.releaseYear, 2007);
});

test('Wave 62: Spotify Tier 2 HTML direct extraction when oEmbed fails never leaks music:musician URL and handles all metadata sources', async t => {
  const { call } = setup(t, (url) => {
    if (url.hostname === 'open.spotify.com' && url.pathname === '/oembed') {
      return new Response('Not found', { status: 404 });
    }
    if (url.pathname === '/track/onlyMusicianUrl') {
      return new Response(`<html><head>
        <meta property="og:title" content="One Last Kiss"/>
        <meta name="music:musician" content="https://open.spotify.com/artist/7lbSsjYACZHn1MSDXPxNF2"/>
      </head></html>`);
    }
    if (url.pathname === '/track/5RhWszHMSKzb7KiXk4Ae0M') {
      return new Response(`<html><head>
        <title>One Last Kiss - Song, Lyrics, and Music Video by Hikaru Utada | Spotify</title>
        <meta property="og:title" content="One Last Kiss"/>
        <meta name="music:musician" content="https://open.spotify.com/artist/7lbSsjYACZHn1MSDXPxNF2"/>
        <meta name="music:musician_description" content="Hikaru Utada"/>
        <meta name="music:release_date" content="2021-03-09"/>
        <meta property="og:image" content="https://i.scdn.co/image/640"/>
      </head></html>`);
    }
    if (url.pathname === '/album/titleFallback') {
      return new Response(`<html><head>
        <title>Listen to 1989 - Album by Taylor Swift | Spotify</title>
        <meta property="og:title" content="Listen to 1989 - Album by Taylor Swift | Spotify"/>
        <meta property="og:description" content="Taylor Swift · Album · 2014 · 13 songs"/>
        <meta name="music:musician" content="https://open.spotify.com/artist/06HL4z0CvFAxyc27GXpf02"/>
      </head></html>`);
    }
    if (url.pathname === '/track/descFallback') {
      return new Response(`<html><head>
        <meta property="og:title" content="One Last Kiss"/>
        <meta name="description" content="Listen to One Last Kiss on Spotify. Song · Hikaru Utada · 2021"/>
        <meta name="music:musician" content="https://open.spotify.com/artist/7lbSsjYACZHn1MSDXPxNF2"/>
      </head></html>`);
    }
    if (url.pathname === '/track/titleByFallback') {
      return new Response(`<html><head>
        <title>One Last Kiss - Song, Lyrics, and Music Video by Hikaru Utada | Spotify</title>
        <meta name="music:musician" content="https://open.spotify.com/artist/7lbSsjYACZHn1MSDXPxNF2"/>
      </head></html>`);
    }
    if (url.pathname === '/track/spaShell') {
      return new Response('<html><head><title>Spotify – Web Player</title></head></html>');
    }
    throw new Error('unexpected ' + url.href);
  });

  const urlOnly = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/track/onlyMusicianUrl'))).json();
  assert.equal(urlOnly.ok, true);
  assert.equal(urlOnly.tier, 2);
  assert.equal(urlOnly.candidate.title, 'One Last Kiss');
  assert.equal(urlOnly.candidate.creator, undefined);

  const track = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/track/5RhWszHMSKzb7KiXk4Ae0M'))).json();
  assert.equal(track.ok, true);
  assert.equal(track.tier, 2);
  assert.equal(track.candidate.title, 'One Last Kiss');
  assert.equal(track.candidate.creator, 'Hikaru Utada');
  assert.equal(track.candidate.releaseYear, 2021);
  assert.equal(track.candidate.coverUrl, 'https://i.scdn.co/image/640');

  const album = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/album/titleFallback'))).json();
  assert.equal(album.ok, true);
  assert.equal(album.tier, 2);
  assert.equal(album.candidate.title, '1989');
  assert.equal(album.candidate.creator, 'Taylor Swift');
  assert.equal(album.candidate.releaseYear, 2014);
  assert.equal(album.candidate.subtype, 'album');

  const desc = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/track/descFallback'))).json();
  assert.equal(desc.ok, true);
  assert.equal(desc.tier, 2);
  assert.equal(desc.candidate.creator, 'Hikaru Utada');
  assert.equal(desc.candidate.releaseYear, 2021);

  const titleBy = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/track/titleByFallback'))).json();
  assert.equal(titleBy.ok, true);
  assert.equal(titleBy.tier, 2);
  assert.equal(titleBy.candidate.title, 'One Last Kiss');
  assert.equal(titleBy.candidate.creator, 'Hikaru Utada');

  const shell = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/track/spaShell'))).json();
  assert.equal(shell.ok, false);
  assert.equal(shell.reason, 'metadata_not_found');

  // Verify extractSpotifyHtmlDetails priority order: music:musician_description > __NEXT_DATA__ > og:description > description > <title>
  const priorityHtml = `<html><head>
    <title>X - Song by TitleArtist | Spotify</title>
    <meta name="music:musician" content="https://open.spotify.com/artist/bad"/>
    <meta name="music:musician_description" content="DescMetaArtist"/>
    <meta property="og:description" content="OgArtist · Song · 2020"/>
    <meta name="description" content="Listen to X on Spotify. Song · BodyDescArtist · 2019"/>
    <meta name="music:release_date" content="2022-05-01"/>
  </head><script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { state: { data: { entity: { type: 'track', artists: [{ name: 'NextArtist' }] } } } } } })}</script></html>`;
  const parsed = extractSpotifyHtmlDetails(priorityHtml, extractMetaTags(priorityHtml), 'X');
  assert.equal(parsed.creator, 'DescMetaArtist');
  assert.equal(parsed.releaseYear, 2022);
});

test('Wave 62: Global anti-URL sanitization across Tier 1, Tier 2, Tier 3 RSS/HTML, and search providers', async t => {
  const { call } = setup(t, (url) => {
    if (url.hostname === 'www.youtube.com' && url.pathname === '/oembed') {
      return Response.json({ title: 'Track YT', author_name: 'https://www.youtube.com/@BadChannelUrl' });
    }
    if (url.hostname === 'music.apple.com') {
      return new Response(`<html><head>
        <title>Test Track - Apple Music</title>
        <meta property="music:musician" content="https://music.apple.com/artist/123"/>
        <meta name="author" content="J.K. Rowling"/>
        <meta name="music:release_date" content="2023-08-01"/>
      </head></html>`);
    }
    if (url.hostname === 'generic.example' && url.pathname === '/music') {
      return new Response(`<html><head>
        <meta property="og:title" content="Indie Track"/>
        <meta property="music:musician" content="https://generic.example/artist/bad"/>
        <meta property="music:musician_description" content="Dr. Dre"/>
        <meta name="music:release_date" content="1999-11-16"/>
      </head></html>`);
    }
    if (url.hostname === 'feeds.example') {
      return new Response('<rss><channel><title>URL Author Pod</title><itunes:author>https://feeds.example/host</itunes:author></channel></rss>', {
        headers: { 'content-type': 'application/rss+xml' },
      });
    }
    if (url.hostname === 'music.douban.com' && url.pathname === '/subject/1401853/') {
      return new Response('<html><head><meta property="og:title" content="七里香"><meta property="music:musician" content="周杰伦"></head></html>');
    }
    if (url.hostname === 'music.douban.com' && url.pathname === '/j/subject_suggest') {
      return Response.json([
        { id: '1', title: 'Bad Creator Album', author_name: 'open.spotify.com/artist/123', year: '2020' },
        { id: '2', title: 'Good Creator Album', author_name: 'Hikaru Utada', year: '2021' },
      ]);
    }
    throw new Error('unexpected ' + url.href);
  });

  const yt = await (await call('/v1/extract?url=' + encodeURIComponent('https://music.youtube.com/watch?v=dQw4w9WgXcQ'))).json();
  assert.equal(yt.ok, true);
  assert.equal(yt.candidate.creator, undefined);

  const am = await (await call('/v1/extract?url=' + encodeURIComponent('https://music.apple.com/us/song/test/999'))).json();
  // iTunes lookup throws -> Tier 2 fallback: URL music:musician ignored so real author falls through + music:release_date parsed
  assert.equal(am.ok, true);
  assert.equal(am.tier, 2);
  assert.equal(am.candidate.creator, 'J.K. Rowling');
  assert.equal(am.candidate.releaseYear, 2023);

  const gen = await (await call('/v1/extract?url=' + encodeURIComponent('https://generic.example/music'))).json();
  assert.equal(gen.ok, true);
  assert.equal(gen.tier, 3);
  assert.equal(gen.candidate.creator, 'Dr. Dre');
  assert.equal(gen.candidate.releaseYear, 1999);

  const rss = await (await call('/v1/extract?url=' + encodeURIComponent('https://feeds.example/pod.xml'))).json();
  assert.equal(rss.ok, true);
  assert.equal(rss.candidate.creator, undefined);

  const db = await (await call('/v1/extract?url=' + encodeURIComponent('https://music.douban.com/subject/1401853/'))).json();
  assert.equal(db.ok, true);
  assert.equal(db.candidate.creator, '周杰伦');

  const dbSearch = await (await call('/v1/douban/search?q=test&type=audio')).json();
  assert.equal(dbSearch.candidates[0].creator, undefined);
  assert.equal(dbSearch.candidates[1].creator, 'Hikaru Utada');
});
