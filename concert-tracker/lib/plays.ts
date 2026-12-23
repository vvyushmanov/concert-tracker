/** A follow's numbers as stored: Last.fm's, and what Spotify adds to them (#165). */
interface StoredPlays {
  playcount: number;
  playcount12month: number;
  recent: boolean;
  extraPlays: number;
  extraPlays12: number;
}

/** The same follow with the numbers to show and to sort by. Every page reads them through here. */
export function withPlays<T extends StoredPlays>(follow: T): T {
  const year = follow.playcount12month + follow.extraPlays12;
  return {
    ...follow,
    playcount: follow.playcount + follow.extraPlays,
    playcount12month: year,
    recent: year > 0,
  };
}
