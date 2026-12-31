import { effect } from '@preact/signals';
import { render } from 'preact';
import { audio } from './audio/audio';
import { locale } from './i18n';
import { settings } from './settings';
import { App } from './ui/App';
import { installWindowDrag } from './ui/drag';
import { game } from './session';

document.documentElement.lang = locale.value;
const root = document.getElementById('ui')!;
render(<App />, root);
installWindowDrag(root);
effect(() => audio.applySettings(settings.value));

// Expose a tiny hook for automated tests (Playwright) without leaking internals.
(window as unknown as { __game?: () => unknown }).__game = () => game.value;
