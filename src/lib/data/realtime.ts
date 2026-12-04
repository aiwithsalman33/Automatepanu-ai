/**
 * Live row changes for the browser.
 *
 * Hooks and pages describe the table changes they react to here, so the
 * handlers live next to the state they update. This stack has no
 * realtime transport yet, so a feed never delivers a change and never
 * reports `connected`: every screen already loads its data on mount and
 * refetches on navigation, which is what users see today. Wiring a
 * transport (for example server-sent events from the data API) means
 * changing only this file.
 */

export type ChangeEventType = 'INSERT' | 'UPDATE' | 'DELETE';

export interface RowChange<T = Record<string, unknown>> {
  eventType: ChangeEventType;
  new: T;
  old: Partial<T>;
}

export interface ChangeFilter {
  table: string;
  event: ChangeEventType | '*';
  /** PostgREST-style row filter, e.g. `account_id=eq.<uuid>`. */
  filter?: string;
}

export type FeedStatus = 'connected' | 'disconnected';

export interface ChangeFeed {
  on<T = unknown>(
    filter: ChangeFilter,
    handler: (change: RowChange<T>) => void,
  ): ChangeFeed;
  /** Starts listening; `onStatus` hears about connection changes. */
  subscribe(onStatus?: (status: FeedStatus) => void): ChangeFeed;
  close(): void;
}

/** A named change feed. Cheap: holds no connection while there is no transport. */
export function changeFeed(name: string): ChangeFeed {
  void name;
  const feed: ChangeFeed = {
    on: () => feed,
    subscribe: () => feed,
    close: () => {},
  };
  return feed;
}
