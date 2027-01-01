"""The mixtape job (.github/workflows/mixtape.yml). Asks the site what to do, does it, and sends the results back:
  1. listens to recordings it hasn't met and notes where the playing starts and stops;
  2. cuts each kept recording and makes its two files, one with the name, kind and key spoken before and after;
  3. says the name, kind and key of each tune for the playlists that play on the page;
  4. has the site trash files for recordings that were taken off.
Try one file locally: python make.py sample in.m4a out.m4a "Tune name" "A mix" [start end]"""
import base64, json, os, pathlib, subprocess, sys, tempfile, time, urllib.error, urllib.request

import audio

MODELS = pathlib.Path(os.environ.get('VOICE_DIR', 'voice'))
VOICE = os.environ.get('VOICE') or 'bf_emma'
BUDGET = 75 * 60        # stop starting new work after this; the next run carries on
began = time.time()


def http(method, url, data=None, headers=None, tries=3):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=data, method=method, headers=headers or {}), timeout=180) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code < 500 or i == tries - 1:
                raise RuntimeError(f'{method}: HTTP {e.code} {e.read()[:300].decode(errors="replace")}') from None
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if i == tries - 1:
                raise
        time.sleep(4 * (i + 1))


def token():
    """Proves to the site that this is the repo's own workflow. Short-lived, so each call gets its own."""
    j = http('GET', os.environ['ACTIONS_ID_TOKEN_REQUEST_URL'] + '&audience=tunebook-video-audio',
             headers={'authorization': 'bearer ' + os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']})
    return json.loads(j)['value']


def site(method, path, data=None, headers=None):
    return json.loads(http(method, os.environ['SITE'] + '/' + path, data, {
        'authorization': 'Bearer ' + token(), 'user-agent': 'tunebook-mixtape', **(headers or {})}))


def b64(s):
    return base64.urlsafe_b64encode(s.encode()).decode().rstrip('=')


def fetch(url, out):
    out.write_bytes(http('GET', url, headers={'user-agent': 'tunebook-mixtape'}))


def main():
    plan = site('GET', 'job/mixtape')
    print(f"{len(plan['listen'])} new recording(s) to listen to, {len(plan['make'])} of {plan['total']} file(s) to make, {len(plan['names'])} name(s) to say, {plan['stale']} to tidy away")
    failed = 0
    with tempfile.TemporaryDirectory() as d:
        tmp = pathlib.Path(d)
        for f in plan['listen']:
            if time.time() - began > BUDGET:
                break
            try:
                fetch(f['url'], tmp / 'in')
                x = audio.mono(tmp / 'in')
                found = audio.find_tune(x) or (None, None)
                site('POST', 'job/mixtape/trim', json.dumps({'media_id': f['id'], 't0': found[0], 't1': found[1], 'dur': round(len(x) / audio.SR, 2)}).encode(),
                     {'content-type': 'application/json'})
            except Exception as e:      # one bad file must not stop the rest
                failed += 1
                print(f'::warning::Could not listen to one recording: {e}')
        if plan['listen']:
            plan = site('GET', 'job/mixtape')       # the cuts just found belong in the files

        if plan['make'] and not plan['connected']:
            print("Saving to Drive isn't turned on, so no files were made."); return 1
        voice = None
        cuts = {}
        for i in plan['make']:
            if time.time() - began > BUDGET:
                print('Out of time; the next run carries on.'); break
            try:
                key = (i['media_id'], i['t0'], i['t1'])
                if key not in cuts:
                    for old in cuts.values(): old[0].unlink(missing_ok=True)
                    cuts.clear()
                    fetch(i['url'], tmp / 'in')
                    cuts[key] = (tmp / 'cut.wav', audio.cut(tmp / 'in', i['t0'], i['t1'], tmp / 'cut.wav'))
                wav, length = cuts[key]
                spoken = None
                if i['version'] == 'named':
                    voice = voice or audio.Voice(str(MODELS / 'kokoro.onnx'), str(MODELS / 'voices.bin'), VOICE)
                    spoken = tmp / 'name.wav'
                    voice.say(i['title'], i['key'], spoken, kind=i['kind'], french=i['french'], say_as=i['say'])
                out = tmp / 'out.m4a'
                audio.join(wav, out, {'title': i['title'] + (f" ({i['n']})" if i['n'] > 1 else ''), 'genre': i['side'], 'album': 'Mixtape' + (' (with names)' if spoken else ''),
                                      'artist': 'Nate\u2019s recordings', 'comment': f"Key: {i['key']}"}, spoken)
                r = site('POST', f"job/mixtape/file/{i['tune_id']}/{i['src']}/{i['version']}", out.read_bytes(), {'content-type': 'audio/mp4',
                         'x-mix-hash': b64(i['hash']), 'x-mix-seconds': f'{length:.1f}'})
                print('made' if r.get('ok') else 'skipped (changed meanwhile)', i['version'])
            except Exception as e:
                failed += 1
                print(f'::warning::Could not make one file: {e}')
        for n in plan['names']:
            if time.time() - began > BUDGET:
                break
            try:
                voice = voice or audio.Voice(str(MODELS / 'kokoro.onnx'), str(MODELS / 'voices.bin'), VOICE)
                voice.say(n['title'], n['key'], tmp / 'name.wav', kind=n['kind'], french=n['french'], say_as=n['say'])
                audio.small(tmp / 'name.wav', tmp / 'name.m4a')
                site('POST', f"job/mixtape/name/{n['tune_id']}", (tmp / 'name.m4a').read_bytes(), {'content-type': 'audio/mp4', 'x-mix-hash': b64(n['hash'])})
            except Exception as e:
                failed += 1
                print(f'::warning::Could not make one spoken name: {e}')
    while plan['stale'] and site('POST', 'job/mixtape/tidy')['left']:
        pass
    return 1 if failed else 0


def sample(src, out, name, key, start=None, end=None):
    if start is None:
        start, end = audio.find_tune(audio.mono(src)) or (None, None)
        print('playing found at', start, end)
    with tempfile.TemporaryDirectory() as d:
        audio.cut(src, start, end, d + '/cut.wav')
        audio.Voice(str(MODELS / 'kokoro.onnx'), str(MODELS / 'voices.bin'), VOICE).say(name, key, d + '/name.wav')
        audio.join(d + '/cut.wav', out, {'title': name}, d + '/name.wav')


if __name__ == '__main__':
    if sys.argv[1:2] == ['sample']:
        sample(*sys.argv[2:])
    else:
        sys.exit(main())
