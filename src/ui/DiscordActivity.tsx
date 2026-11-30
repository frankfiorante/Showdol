'use client';

import {useEffect} from 'react';

/**
 * Handshake with Discord when Showdol runs as a Discord Activity (/showdol in a server).
 * Discord serves the site at <app id>.discordsays.com and adds frame_id to the first URL;
 * anywhere else this does nothing, and the SDK is only downloaded inside Discord.
 */
export function DiscordActivity() {
  useEffect(() => {
    const {hostname, search} = window.location;
    if (!hostname.endsWith('.discordsays.com') || !new URLSearchParams(search).has('frame_id')) return;
    const appId = hostname.split('.')[0];
    import('@discord/embedded-app-sdk')
      .then(({DiscordSDK}) => new DiscordSDK(appId).ready())
      .catch(err => console.error('[discord] handshake failed', err));
  }, []);
  return null;
}
