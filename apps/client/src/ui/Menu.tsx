import { useEffect, useState } from 'preact/hooks';
import { locale, LOCALES, setLocale, t, clock } from '../i18n';
import { deleteSave, listSaves, type SaveMeta } from '../saves';
import { account, joinWorld, loadGame, newGame, playReplay, signIn, signOut } from '../session';
import { ui } from '../state/store';
import { Options } from './Options';
import { Create } from './Create';

interface WorldInfo {
  id: string;
  name: string;
  players: number;
  playerNames: string[];
  minutes: number;
}

export function Menu() {
  const [name, setName] = useState(localStorage.getItem('playerName') ?? 'Wanderer');
  const [saves, setSaves] = useState<SaveMeta[]>([]);
  const [tab, setTab] = useState<'main' | 'create' | 'load' | 'online' | 'options'>('main');
  const [worlds, setWorlds] = useState<WorldInfo[] | null>(null);
  const [online, setOnline] = useState<string | null>(null);
  const [newWorld, setNewWorld] = useState('');
  const [accName, setAccName] = useState('');
  const [accPass, setAccPass] = useState('');
  const [accError, setAccError] = useState<string | null>(null);
  const sign = async (create: boolean): Promise<void> => {
    setAccError(await signIn(accName, accPass, create));
    setAccPass('');
  };
  useEffect(() => {
    void listSaves().then(setSaves).catch(() => setSaves([]));
  }, [tab]);
  useEffect(() => {
    if (tab !== 'online') return;
    fetch('/api/worlds')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { worlds: WorldInfo[] }) => {
        setWorlds(d.worlds);
        setOnline(null);
      })
      .catch(() => setOnline('The game server is not reachable. Single-player still works.'));
  }, [tab]);
  const remember = (): void => localStorage.setItem('playerName', name);
  const replayFile = (e: Event): void => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) void f.text().then(playReplay);
  };
  const partyFile = (e: Event): void => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    void f.text().then((text) => {
      try {
        if ((JSON.parse(text) as { kind?: string }).kind !== 'thornwick-party') throw new Error();
      } catch {
        ui.error.value = t('ui.party_invalid');
        return;
      }
      remember();
      void newGame(name, text);
    });
  };
  const createWorld = async (): Promise<void> => {
    const r = await fetch('/api/worlds', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: newWorld }) });
    const d = (await r.json()) as WorldInfo & { error?: string };
    if (d.error) setOnline(d.error);
    else setWorlds([...(worlds ?? []), d]);
  };
  return (
    <div class="menu">
      <div class="menu-card ui-panel">
        <h1>{t('ui.title')}</h1>
        <div class="subtitle">{t('ui.subtitle')}</div>
        {ui.error.value && <div class="error">{ui.error.value}</div>}
        {tab !== 'create' && (
          <label class="field">
            {t('ui.player_name')}
            <input value={name} maxLength={24} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          </label>
        )}
        {tab === 'main' && (
          <div class="menu-buttons">
            <button class="primary" onClick={() => setTab('create')}>{t('ui.new_game')}</button>
            {saves[0] && <button onClick={() => (remember(), void loadGame(saves[0]!.id, saves[0]!.name))}>{t('ui.continue')} <small>{saves[0].name} · {clock(saves[0].minutes)}</small></button>}
            <button onClick={() => setTab('load')}>{t('ui.load_game')}</button>
            <button onClick={() => setTab('online')}>{t('ui.join_online')}</button>
            <label class="button">
              {t('ui.import_party')}
              <input type="file" accept=".json" style="display:none" onChange={partyFile} />
            </label>
            <label class="button">
              {t('ui.replay')}…
              <input type="file" accept=".json" style="display:none" onChange={replayFile} />
            </label>
            <button onClick={() => setTab('options')}>{t('ui.options')}</button>
            <div class="lang">
              {LOCALES.map((l) => (
                <button class={l === locale.value ? 'on' : ''} onClick={() => setLocale(l)}>{l.toUpperCase()}</button>
              ))}
            </div>
          </div>
        )}
        {tab === 'create' && <Create name={name} onName={setName} onBegin={(b) => (remember(), void newGame(b.name, undefined, b))} onBack={() => setTab('main')} />}
        {tab === 'load' && (
          <div class="save-list">
            {!saves.length && <p>{t('ui.no_saves')}</p>}
            {saves.map((s) => (
              <div class="save-row">
                <button class="grow" onClick={() => (remember(), void loadGame(s.id, s.name))}>
                  <b>{s.name}</b> <small>{clock(s.minutes)} · {new Date(s.created).toLocaleString()} · {(s.bytes / 1024).toFixed(1)} KB</small>
                </button>
                <button class="danger" onClick={() => void deleteSave(s.id).then(() => listSaves().then(setSaves))}>✕</button>
              </div>
            ))}
            <button onClick={() => setTab('main')}>{t('ui.cancel')}</button>
          </div>
        )}
        {tab === 'online' && (
          <div class="save-list">
            {online && <p class="error">{online}</p>}
            {!online && (
              <div class="account">
                {account.value ? (
                  <div class="save-row">
                    <span class="grow">{t('ui.signed_in', { name: account.value.name })}</span>
                    <button onClick={() => signOut()}>{t('ui.sign_out')}</button>
                  </div>
                ) : (
                  <form
                    class="save-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void sign(false);
                    }}
                  >
                    <input name="account" autocomplete="username" placeholder={t('ui.account_name')} value={accName} onInput={(e) => setAccName((e.target as HTMLInputElement).value)} />
                    <input name="password" type="password" autocomplete="current-password" placeholder={t('ui.password')} value={accPass} onInput={(e) => setAccPass((e.target as HTMLInputElement).value)} />
                    <button type="submit">{t('ui.sign_in')}</button>
                    <button type="button" onClick={() => void sign(true)}>{t('ui.sign_up')}</button>
                  </form>
                )}
                {accError && <p class="error">{accError}</p>}
                {!account.value && <small>{t('ui.account_hint')}</small>}
              </div>
            )}
            {worlds?.map((w) => (
              <button class="grow" onClick={() => (remember(), void joinWorld(w.id, name))}>
                <b>{w.name}</b> <small>{w.players} {t('ui.players')} {w.playerNames.length ? `(${w.playerNames.join(', ')})` : ''} · {clock(w.minutes)}</small>
              </button>
            ))}
            {worlds && (
              <div class="save-row">
                <input placeholder={t('ui.world_name')} value={newWorld} onInput={(e) => setNewWorld((e.target as HTMLInputElement).value)} />
                <button onClick={() => void createWorld()}>+</button>
              </div>
            )}
            <button onClick={() => setTab('main')}>{t('ui.cancel')}</button>
          </div>
        )}
        {tab === 'options' && (
          <div>
            <Options />
            <button onClick={() => setTab('main')}>{t('ui.close')}</button>
          </div>
        )}
      </div>
    </div>
  );
}
