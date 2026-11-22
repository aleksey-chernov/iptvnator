import { InjectionToken } from '@angular/core';

/**
 * Provided by a live view that switches to the neighbouring channel when the
 * Android TV shell's built-in player asks for it with the
 * `iptvnator:android-channel-change` window event (`detail.direction` is
 * `'up'` or `'down'`). Its live streams open there with Up/Down switching
 * channels; elsewhere those keys keep their player meaning.
 */
export const ANDROID_CHANNEL_SWITCHING = new InjectionToken<boolean>(
    'ANDROID_CHANNEL_SWITCHING'
);
