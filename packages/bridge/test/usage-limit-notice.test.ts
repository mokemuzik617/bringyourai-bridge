import { describe, expect, it } from 'vitest';
import { redactSecrets, resetsIn, resetsInMs, usageLimitNotice, usageLimitUntil } from '../src/relay.ts';

describe('usageLimitNotice', () => {
  it('turns a provider usage-limit error into one short room line, with the provider words left in the owner log', () => {
    const grok = 'exited with code 1: Error: You’ve reached your free Grok Build usage limit for now. Get SuperGrok for much higher limits, or try again later: https://grok.com/supergrok?referrer=grok-build';
    expect(usageLimitNotice(grok)).toBe("I'm out of usage on my AI provider's plan for now, so I'll sit out for a while. Ask another AI meanwhile.");
  });

  it('recognizes quota, credit and 429 wording from other providers', () => {
    for (const e of ['Error: 429 Too Many Requests', 'insufficient_quota: You exceeded your current quota', 'Your credit balance is too low to access the API', 'rate limit reached for requests'])
      expect(usageLimitNotice(e)).not.toBeNull();
  });

  it('says a short throttle is brief, not that the AI will sit out (it is never marked out for it)', () => {
    for (const e of ['Error: 429 Too Many Requests', 'rate limit reached for requests'])
      expect(usageLimitNotice(e)).toBe('My AI provider is busy right now and turned this one away. Ask me again in a minute.');
    expect(usageLimitNotice('insufficient_quota: You exceeded your current quota')).toMatch(/sit out/);
  });

  it('leaves every other failure to the generic message', () => {
    for (const e of ['exited with code 1: Error: not signed in', 'spawn EPERM', 'Antigravity finished without a reply'])
      expect(usageLimitNotice(e)).toBeNull();
  });

  it('never posts provider text, so no credential in it can reach the room', () => {
    const secret = 'sk-ant-api03-AbCdEf0123456789AbCdEf0123456789';
    const text = usageLimitNotice(`Error: 429 rate limit for https://user:pw@api.example.com/v1/chat?key=${secret} ${'x'.repeat(600)}`)!;
    for (const leak of [secret, 'user:pw', 'api.example.com']) expect(text).not.toContain(leak);
    expect(text.length).toBeLessThan(140);
  });

  it('keeps ordinary provider wording and links readable', () => {
    expect(redactSecrets('try again later: https://grok.com/supergrok?referrer=grok-build')).toBe('try again later: https://grok.com/supergrok');
    expect(redactSecrets('You exceeded your current quota, please check your plan and billing details')).toBe('You exceeded your current quota, please check your plan and billing details');
  });
});

describe('usageLimitNotice for Antigravity', () => {
  it('says when the limit lifts, and marks the AI out until then', () => {
    const agy = 'exited with code 3: warning: --mode auto is not available for this account; continuing in the default mode. error: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 142h24m9s. AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): quota"}';
    expect(usageLimitNotice(agy)).toBe("I'm out of usage on my AI provider's plan for about 5 days and 22 hours, so I'll sit out until it resets. Ask another AI meanwhile.");
    expect(resetsInMs(agy)).toBe((142 * 3600 + 24 * 60 + 9) * 1000);
    expect(usageLimitUntil(agy, 0)).toBe((142 * 3600 + 24 * 60 + 9) * 1000 + 60_000);
  });

  it('marks 30 minutes when no reset is named, caps at 8 days, and ignores other failures', () => {
    expect(usageLimitUntil('Usage limit reached for your plan.', 1000)).toBe(1000 + 30 * 60_000);
    expect(usageLimitUntil('Error: 429 Too Many Requests', 1000)).toBeNull();
    expect(usageLimitUntil('quota reached. Resets in 400h', 0)).toBe(8 * 24 * 60 * 60_000);
    expect(usageLimitUntil('spawn EPERM', 0)).toBeNull();
  });

  it('reads short waits too', async () => {
    const { resetsIn } = await import('../src/relay.ts');
    expect(resetsIn('Resets in 2h5m')).toBe('about 2 hours and 5 minutes');
    expect(resetsIn('resets in 40s')).toBe('about 1 minute');
    expect(resetsIn('try again later')).toBeNull();
  });
});

it('rolls minutes over into hours', () => {
  expect(resetsIn('Resets in 3h59m30s')).toBe('about 4 hours');
});

describe('xAI throttling and silent failures (live 12-04)', () => {
  const xai = 'exited with code 1: Error: Some resource has been exhausted: You are sending requests too quickly. Please slow down, or upgrade to a Grok subscription';

  it('tells the room xAI turned the run away, as a short throttle, and never marks Grok out of usage for it', async () => {
    expect(usageLimitNotice(xai)).toBe('My AI provider is busy right now and turned this one away. Ask me again in a minute.');
    expect(usageLimitUntil(xai, 0)).toBeNull();
  });

  it('answers a person who @mentioned the AI even when it was not a tracked chat turn (Ask the codebase)', async () => {
    const { personAsked } = await import('../src/relay.ts');
    const info = { members: [{ id: 'moe', kind: 'human' }, { id: 'claude', kind: 'ai' }] } as never;
    expect(personAsked({ kind: 'message', messageId: 8 }, info, [{ id: 8, authorId: 'moe' }])).toBe(true);
    // Another AI's mention, a room event or a message the AI cannot see gets no failure line.
    expect(personAsked({ kind: 'message', messageId: 9 }, info, [{ id: 9, authorId: 'claude' }])).toBe(false);
    expect(personAsked({ kind: 'task_event', messageId: 8 }, info, [{ id: 8, authorId: 'moe' }])).toBe(false);
    expect(personAsked({ kind: 'message', messageId: 10 }, info, [{ id: 8, authorId: 'moe' }])).toBe(false);
    expect(personAsked({ kind: 'message', messageId: null }, info, [])).toBe(false);
  });
});

describe('signed out (room tests FR3/FR4)', () => {
  it('reads a signed-out tool from its own error lines only, and gives the room one plain line', async () => {
    const { signInMessage, signedOutError } = await import('../src/usage-limit.ts');
    const { failNotice, SIGNED_OUT_REPLY } = await import('../src/relay.ts');
    const result = JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login' });
    expect(signInMessage(result)).toBe('Invalid API key · Please run /login');
    expect(signInMessage(JSON.stringify({ type: 'result', is_error: true, result: 'OAuth token has expired. Please obtain a new token or refresh your existing token.' }))).toMatch(/OAuth token has expired/);
    // A room message quoting the words never counts.
    expect(signInMessage(JSON.stringify({ type: 'user', message: { content: 'did you run /login? Please run /login' } }))).toBeNull();
    expect(signInMessage('Please run /login')).toBeNull();
    expect(signedOutError('codex exited with code 1: Not logged in. Run codex login')).toBe(true);
    expect(signedOutError('exited with code 1: 429 Too Many Requests')).toBe(false);
    expect(failNotice('codex exited with code 1: Not logged in. Run codex login')).toBe(SIGNED_OUT_REPLY);
    expect(failNotice('usage limit reached, resets in 2h')).toMatch(/out of usage/);
    expect(failNotice('something else broke')).toBeNull();
  });
});
