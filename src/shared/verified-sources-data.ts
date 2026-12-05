import type { DeclarativeRuleBadge } from './badge-schema.ts';

export interface VerifiedSourceDefinition {
  namespace: string;
  aliases?: readonly string[];
  displayName: string;
  hosts: readonly string[];
  badge: DeclarativeRuleBadge;
}

const def = (
  namespace: string,
  displayName: string,
  hosts: readonly string[],
  badge: DeclarativeRuleBadge,
  aliases?: readonly string[],
): VerifiedSourceDefinition =>
  aliases ? { namespace, aliases, displayName, hosts, badge } : { namespace, displayName, hosts, badge };

/**
 * Canonical 86 authoritative verified media catalog & store sources (220 host patterns).
 * Combines the 72 curated authoritative catalog sources and the 14 official starter pack sites.
 */
export const AUTHORITATIVE_VERIFIED_SOURCES: readonly VerifiedSourceDefinition[] = [
  // Curated authoritative catalog & store domains (72)
  def('steam', 'Steam', ['store.steampowered.com', 'steamcommunity.com', 'steampowered.com'], { label: 'ST', bg: '#132E53', fg: '#FFFFFF', icon: 'steam' }),
  def('douban', 'Douban', ['douban.com', 'www.douban.com', 'book.douban.com', 'movie.douban.com', 'music.douban.com', 'm.douban.com'], { label: 'DB', bg: '#00B51D', fg: '#FFFFFF', icon: 'douban' }, ['douban_game', 'douban_book', 'douban_movie', 'douban_music']),
  def('bangumi', 'Bangumi', ['bgm.tv', 'bangumi.tv', 'chii.in'], { label: 'BG', bg: '#F09199', fg: '#FFFFFF', icon: 'bangumi' }, ['bgm']),
  def('vndb', 'VNDB', ['vndb.org', 'www.vndb.org'], { label: 'VN', bg: '#142841', fg: '#FFFFFF', icon: 'vndb' }),
  def('erogamescape', 'ErogameScape', ['erogamescape.dyndns.org', 'erogamescape.org'], { label: 'ES', bg: '#D97706', fg: '#FFFFFF', icon: 'game' }, ['egs']),
  def('dlsite', 'DLsite', ['dlsite.com', 'www.dlsite.com'], { label: 'DL', bg: '#052A83', fg: '#FFFFFF', icon: 'dlsite' }),
  def('fanza', 'FANZA', ['dmm.co.jp', 'www.dmm.co.jp', 'dlsoft.dmm.co.jp', 'fanza.com', 'www.fanza.com'], { label: 'FZ', bg: '#B91C1C', fg: '#FFFFFF', icon: 'fanza' }, ['dmm']),
  def('getchu', 'Getchu', ['getchu.com', 'www.getchu.com'], { label: 'GC', bg: '#BE185D', fg: '#FFFFFF', icon: 'game' }),
  def('2dfan', '2DFan', ['2dfan.com', 'www.2dfan.com'], { label: '2DF', bg: '#EC4899', fg: '#FFFFFF', icon: 'game' }),
  def('imdb', 'IMDb', ['imdb.com', 'www.imdb.com', 'm.imdb.com'], { label: 'IM', bg: '#F5C518', fg: '#111827', icon: 'film' }),
  def('thetvdb', 'TheTVDB', ['thetvdb.com', 'www.thetvdb.com'], { label: 'TV', bg: '#15803D', fg: '#FFFFFF', icon: 'film' }, ['tvdb']),
  def('spotify', 'Spotify', ['open.spotify.com', 'spotify.com', 'www.spotify.com'], { label: 'SP', bg: '#14833B', fg: '#FFFFFF', icon: 'spotify' }),
  def('applemusic', 'Apple Music', ['music.apple.com', 'itunes.apple.com'], { label: 'AM', bg: '#D9264E', fg: '#FFFFFF', icon: 'music' }, ['apple_music', 'apple-music', 'itunes']),
  def('youtubemusic', 'YouTube Music', ['music.youtube.com'], { label: 'YTM', bg: '#DC2626', fg: '#FFFFFF', icon: 'music' }, ['ytmusic']),
  def('bandcamp', 'Bandcamp', ['bandcamp.com', '*.bandcamp.com'], { label: 'BC', bg: '#1DA0C3', fg: '#FFFFFF', icon: 'music' }),
  def('xiaoyuzhou', 'Xiaoyuzhou', ['xiaoyuzhoufm.com', 'www.xiaoyuzhoufm.com'], { label: 'XYZ', bg: '#0EA5E9', fg: '#FFFFFF', icon: 'music' }),
  def('applepodcasts', 'Apple Podcasts', ['podcasts.apple.com'], { label: 'POD', bg: '#872EC4', fg: '#FFFFFF', icon: 'music' }, ['apple_podcasts', 'podcasts']),
  def('googlebooks', 'Google Books', ['books.google.com', 'books.google.co.jp', 'books.google.co.uk', 'books.google.com.tw', 'books.google.com.hk'], { label: 'GB', bg: '#1A73E8', fg: '#FFFFFF', icon: 'book' }, ['google_books', 'gbooks']),
  def('netease', 'NetEase Cloud Music', ['music.163.com'], { label: 'NCM', bg: '#C20C0C', fg: '#FFFFFF', icon: 'netease' }, ['ncm']),
  def('discogs', 'Discogs', ['discogs.com', 'www.discogs.com'], { label: 'DC', bg: '#222222', fg: '#FFFFFF', icon: 'music' }),
  def('anilist', 'AniList', ['anilist.co', 'www.anilist.co'], { label: 'AL', bg: '#1E293B', fg: '#3DB4F2', icon: 'film' }),
  def('gog', 'GOG', ['gog.com', 'www.gog.com'], { label: 'GOG', bg: '#5C2D91', fg: '#FFFFFF', icon: 'game' }),
  def('itch', 'Itch.io', ['itch.io', '*.itch.io'], { label: 'IT', bg: '#D93848', fg: '#FFFFFF', icon: 'game' }, ['itchio', 'itch.io']),
  def('epic', 'Epic Games', ['store.epicgames.com', 'epicgames.com', 'www.epicgames.com'], { label: 'EG', bg: '#18181B', fg: '#FFFFFF', icon: 'game' }, ['epicgames']),
  def('bgg', 'BoardGameGeek', ['boardgamegeek.com', 'www.boardgamegeek.com'], { label: 'BGG', bg: '#FF5100', fg: '#FFFFFF', icon: 'game' }, ['boardgamegeek']),
  def('mobygames', 'MobyGames', ['mobygames.com', 'www.mobygames.com'], { label: 'MB', bg: '#1E40AF', fg: '#FFFFFF', icon: 'game' }),
  def('metacritic', 'Metacritic', ['metacritic.com', 'www.metacritic.com'], { label: 'MC', bg: '#1F2937', fg: '#FFCC34', icon: 'globe' }),
  def('opencritic', 'OpenCritic', ['opencritic.com', 'www.opencritic.com'], { label: 'OC', bg: '#C62828', fg: '#FFFFFF', icon: 'game' }),
  def('bookwalker', 'BookWalker', ['bookwalker.jp', 'global.bookwalker.jp', 'bookwalker.com.tw', 'www.bookwalker.com.tw'], { label: 'BW', bg: '#1B5E20', fg: '#FFFFFF', icon: 'book' }),
  def('books_tw', 'Books.com.tw', ['books.com.tw', 'www.books.com.tw'], { label: 'BK', bg: '#0E7C5B', fg: '#FFFFFF', icon: 'book' }, ['books.com.tw']),
  def('fanqie', 'Fanqie Novel', ['fanqienovel.com', 'www.fanqienovel.com', 'm.fanqienovel.com', 'changdunovel.com'], { label: 'FQ', bg: '#FF5E2B', fg: '#FFFFFF', icon: 'book' }),
  def('jjwxc', 'JJWXC', ['jjwxc.net', 'www.jjwxc.net', 'm.jjwxc.net', 'my.jjwxc.net'], { label: 'JJ', bg: '#16A34A', fg: '#FFFFFF', icon: 'book' }),
  def('ciweimao', 'Ciweimao', ['ciweimao.com', 'www.ciweimao.com', 'wap.ciweimao.com', 'mip.ciweimao.com'], { label: 'CW', bg: '#EA580C', fg: '#FFFFFF', icon: 'book' }),
  def('sfacg', 'SFACG', ['book.sfacg.com', 'm.sfacg.com', 'sfacg.com', 'www.sfacg.com'], { label: 'SF', bg: '#F59E0B', fg: '#111827', icon: 'book' }),
  def('wenku8', 'Wenku8', ['wenku8.net', 'www.wenku8.net', 'www.wenku8.cc', 'wenku8.cc'], { label: 'W8', bg: '#2563EB', fg: '#FFFFFF', icon: 'book' }),
  def('gongzicp', 'Gongzicp', ['gongzicp.com', 'www.gongzicp.com', 'm.gongzicp.com'], { label: 'CP', bg: '#0D9488', fg: '#FFFFFF', icon: 'book' }),
  def('readmoo', 'Readmoo', ['readmoo.com', 'www.readmoo.com', 'store.readmoo.com'], { label: 'RM', bg: '#0284C7', fg: '#FFFFFF', icon: 'book' }),
  def('ypshuo', 'Ypshuo', ['ypshuo.com', 'www.ypshuo.com'], { label: 'YP', bg: '#4F46E5', fg: '#FFFFFF', icon: 'book' }),
  def('ranobedb', 'RanobeDB', ['ranobedb.org', 'www.ranobedb.org'], { label: 'RN', bg: '#3B82F6', fg: '#FFFFFF', icon: 'book' }),
  def('syosetsu', 'Syosetsu', ['ncode.syosetsu.com', 'novel18.syosetsu.com', 'syosetsu.com', 'www.syosetsu.com'], { label: 'NR', bg: '#1D4ED8', fg: '#FFFFFF', icon: 'book' }, ['narou']),
  def('kakuyomu', 'Kakuyomu', ['kakuyomu.jp', 'www.kakuyomu.jp'], { label: 'KK', bg: '#0EA5E9', fg: '#FFFFFF', icon: 'book' }),
  def('kadokawa', 'KADOKAWA', ['kadokawa.co.jp', 'www.kadokawa.co.jp'], { label: 'KD', bg: '#1E40AF', fg: '#FFFFFF', icon: 'book' }),
  def('dengekibunko', 'Dengeki Bunko', ['dengekibunko.jp', 'www.dengekibunko.jp'], { label: 'DG', bg: '#DC2626', fg: '#FFFFFF', icon: 'book' }),
  def('mfbunkoj', 'MF Bunko J', ['mfbunkoj.jp', 'www.mfbunkoj.jp'], { label: 'MF', bg: '#E11D48', fg: '#FFFFFF', icon: 'book' }),
  def('gabunko', 'GA Bunko', ['ga.sbcr.jp'], { label: 'GA', bg: '#0369A1', fg: '#FFFFFF', icon: 'book' }),
  def('fantasiabunko', 'Fantasia Bunko', ['fantasiabunko.jp', 'www.fantasiabunko.jp'], { label: 'FB', bg: '#7C3AED', fg: '#FFFFFF', icon: 'book' }),
  def('sneakerbunko', 'Sneaker Bunko', ['sneakerbunko.jp', 'www.sneakerbunko.jp'], { label: 'SB', bg: '#2563EB', fg: '#FFFFFF', icon: 'book' }),
  def('gagagabunko', 'Gagaga Bunko', ['gagagabunko.jp', 'www.gagagabunko.jp'], { label: 'GG', bg: '#EA580C', fg: '#FFFFFF', icon: 'book' }),
  def('overlap', 'OVERLAP', ['over-lap.co.jp', 'www.over-lap.co.jp'], { label: 'OL', bg: '#0F766E', fg: '#FFFFFF', icon: 'book' }),
  def('dashx', 'Dash X Bunko', ['dash.shueisha.co.jp'], { label: 'DX', bg: '#B91C1C', fg: '#FFFFFF', icon: 'book' }),
  def('ndl', 'NDL Search', ['ndlsearch.ndl.go.jp'], { label: 'NDL', bg: '#1E293B', fg: '#FFFFFF', icon: 'book' }),
  def('hameln', 'Hameln', ['syosetu.org', 'www.syosetu.org'], { label: 'HM', bg: '#047857', fg: '#FFFFFF', icon: 'book' }),
  def('alphapolis', 'AlphaPolis', ['alphapolis.co.jp', 'www.alphapolis.co.jp'], { label: 'AP', bg: '#0F172A', fg: '#FFFFFF', icon: 'book' }),
  def('novelpia', 'Novelpia', ['novelpia.com', 'www.novelpia.com', 'global.novelpia.com'], { label: 'NP', bg: '#6D28D9', fg: '#FFFFFF', icon: 'book' }),
  def('munpia', 'Munpia', ['novel.munpia.com', 'munpia.com', 'www.munpia.com'], { label: 'MP', bg: '#1D4ED8', fg: '#FFFFFF', icon: 'book' }),
  def('kakaopage', 'KakaoPage', ['page.kakao.com'], { label: 'KP', bg: '#FACC15', fg: '#111827', icon: 'book' }),
  def('naverseries', 'Naver Series', ['series.naver.com', 'm.series.naver.com'], { label: 'NS', bg: '#03C75A', fg: '#FFFFFF', icon: 'book' }),
  def('ridibooks', 'Ridibooks', ['ridibooks.com', 'www.ridibooks.com'], { label: 'RD', bg: '#1F8CE6', fg: '#FFFFFF', icon: 'book' }),
  def('novelupdates', 'NovelUpdates', ['novelupdates.com', 'www.novelupdates.com'], { label: 'NU', bg: '#334155', fg: '#FFFFFF', icon: 'book' }),
  def('ao3', 'AO3', ['archiveofourown.org', 'www.archiveofourown.org'], { label: 'AO3', bg: '#990000', fg: '#FFFFFF', icon: 'book' }, ['archiveofourown']),
  def('mangaupdates', 'MangaUpdates', ['mangaupdates.com', 'www.mangaupdates.com'], { label: 'MU', bg: '#2563EB', fg: '#FFFFFF', icon: 'book' }, ['bakaupdates']),
  def('openlibrary', 'Open Library', ['openlibrary.org', 'www.openlibrary.org'], { label: 'OLB', bg: '#0369A1', fg: '#FFFFFF', icon: 'book' }),
  def('storygraph', 'StoryGraph', ['app.thestorygraph.com', 'thestorygraph.com', 'www.thestorygraph.com'], { label: 'SG', bg: '#0F766E', fg: '#FFFFFF', icon: 'book' }),
  def('worldcat', 'WorldCat', ['worldcat.org', 'www.worldcat.org', 'search.worldcat.org'], { label: 'WC', bg: '#0284C7', fg: '#FFFFFF', icon: 'book' }),
  def('bnf', 'BnF', ['catalogue.bnf.fr', 'data.bnf.fr'], { label: 'BNF', bg: '#1E293B', fg: '#FFFFFF', icon: 'book' }),
  def('bibliotek_dk', 'Bibliotek.dk', ['bibliotek.dk', 'www.bibliotek.dk'], { label: 'BDK', bg: '#1D4ED8', fg: '#FFFFFF', icon: 'book' }),
  def('bookwyrm', 'BookWyrm', ['bookwyrm.social', 'www.bookwyrm.social'], { label: 'BWY', bg: '#7C3AED', fg: '#FFFFFF', icon: 'book' }),
  def('royalroad', 'Royal Road', ['royalroad.com', 'www.royalroad.com'], { label: 'RR', bg: '#1E3A8A', fg: '#FFFFFF', icon: 'book' }),
  def('amazon', 'Amazon', [
    'amazon.com', 'www.amazon.com',
    'amazon.co.jp', 'www.amazon.co.jp',
    'amazon.co.uk', 'www.amazon.co.uk',
    'amazon.de', 'www.amazon.de',
    'amazon.fr', 'www.amazon.fr',
    'amazon.ca', 'www.amazon.ca',
    'amazon.cn', 'www.amazon.cn',
  ], { label: 'AZ', bg: '#232F3E', fg: '#FF9900', icon: 'book' }),
  def('wikipedia', 'Wikipedia', ['wikipedia.org', '*.wikipedia.org'], { label: 'WK', bg: '#27272A', fg: '#FFFFFF', icon: 'globe' }, ['wiki']),
  def('wikidata', 'Wikidata', ['wikidata.org', 'www.wikidata.org'], { label: 'WD', bg: '#334155', fg: '#FFFFFF', icon: 'globe' }),
  def('moegirl', 'Moegirlpedia', ['moegirl.org.cn', 'zh.moegirl.org.cn', 'mzh.moegirl.org.cn', 'moegirl.org', 'zh.moegirl.org'], { label: 'MG', bg: '#15803D', fg: '#FFFFFF', icon: 'globe' }),

  // Official community starter pack sites (14)
  def('xbox', 'Xbox', ['xbox.com', 'www.xbox.com'], { label: 'XB', bg: '#107C10', fg: '#FFFFFF', icon: 'game' }),
  def('neodb', 'NeoDB', ['neodb.social', 'www.neodb.social'], { label: 'NDB', bg: '#083B66', fg: '#FFFFFF', icon: 'globe' }),
  def('letterboxd', 'Letterboxd', ['letterboxd.com', 'www.letterboxd.com'], { label: 'LB', bg: '#14181C', fg: '#00E054', icon: 'film' }),
  def('mal', 'MyAnimeList', ['myanimelist.net', 'www.myanimelist.net'], { label: 'MAL', bg: '#2E51A2', fg: '#FFFFFF', icon: 'film' }, ['myanimelist']),
  def('goodreads', 'Goodreads', ['goodreads.com', 'www.goodreads.com'], { label: 'GR', bg: '#553B08', fg: '#F4F1EA', icon: 'book' }),
  def('howlongtobeat', 'HowLongToBeat', ['howlongtobeat.com', 'www.howlongtobeat.com'], { label: 'HLB', bg: '#1E3A5F', fg: '#FFFFFF', icon: 'game' }),
  def('taptap', 'TapTap', ['taptap.cn', 'www.taptap.cn', 'taptap.io', 'www.taptap.io'], { label: 'TT', bg: '#0D7A76', fg: '#FFFFFF', icon: 'game' }),
  def('igdb', 'IGDB', ['igdb.com', 'www.igdb.com'], { label: 'IG', bg: '#6441A5', fg: '#FFFFFF', icon: 'game' }),
  def('qidian', 'Qidian', ['book.qidian.com', 'qidian.com', 'www.qidian.com', 'm.qidian.com', 'read.qidian.com'], { label: 'QD', bg: '#BF2C24', fg: '#FFFFFF', icon: 'qidian' }),
  def('tmdb', 'TMDB', ['themoviedb.org', 'www.themoviedb.org'], { label: 'TM', bg: '#032541', fg: '#90CEA1', icon: 'tmdb' }),
  def('bilibili', 'Bilibili', ['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'], { label: 'BL', bg: '#CC3363', fg: '#FFFFFF', icon: 'bilibili' }),
  def('weread', 'WeRead', ['weread.qq.com'], { label: 'WR', bg: '#1B6EF3', fg: '#FFFFFF', icon: 'weread' }),
  def('rym', 'RateYourMusic', ['rateyourmusic.com', 'www.rateyourmusic.com'], { label: 'RYM', bg: '#1D4E89', fg: '#FFFFFF', icon: 'music' }, ['rateyourmusic']),
  def('musicbrainz', 'MusicBrainz', ['musicbrainz.org', 'www.musicbrainz.org'], { label: 'MB', bg: '#BA478F', fg: '#FFFFFF', icon: 'music' }),
];
