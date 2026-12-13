#!/usr/bin/env node
/**
 * Drive the real intersection build through the deployed app and report the
 * staged plan. This is the acceptance run for the AI's electronics work: it
 * uses the user's configured provider, not a mock, so it is a manual gate,
 * not a CI test.
 *
 * Prerequisites:
 *   - Chrome with --remote-debugging-port=9222
 *   - the app served at FRONTEND (default http://localhost:5173)
 *   - an AI provider configured in that browser (OpenCode Go, OpenRouter, …)
 *
 * Usage:
 *   node scripts/intersection-acceptance.mjs
 *   FRONTEND=https://ohara.tplinkdns.com BASIC_AUTH=user:pass \
 *     node scripts/intersection-acceptance.mjs
 *
 * Exits 0 when all eight stages are done, 1 on a failed stage, 2 on a setup
 * problem (no provider, no panel, no plan).
 */

const CDP_HTTP = process.env.CDP_HTTP || 'http://localhost:9222';
const FRONTEND = process.env.FRONTEND || 'http://localhost:5173';
const BASIC_AUTH = process.env.BASIC_AUTH || '';
const TIMEOUT_MS = Number(process.env.ACCEPTANCE_TIMEOUT_MS || 30 * 60 * 1000);
const EXAMPLE_PATH = '/example/traffic-intersection-mega';
const PROMPT = 'Build the traffic intersection assignment from the traffic knowledge.';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getPageTarget() {
  const response = await fetch(`${CDP_HTTP}/json`);
  const targets = await response.json();
  const page = targets.find((target) => target.type === 'page');
  if (!page) throw new Error('No Chrome page target on ' + CDP_HTTP);
  return page;
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true });
      this.ws.addEventListener('error', (event) => reject(event), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data.toString());
      if (message.id == null) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text ||
          'evaluate failed',
      );
    }
    return result.result?.value;
  }

  close() {
    this.ws.close();
  }
}

function report(plan, extra) {
  const stages = plan?.stages ?? [];
  return {
    ok: stages.length > 0 && stages.every((stage) => stage.status === 'done'),
    done: stages.filter((stage) => stage.status === 'done').length,
    total: stages.length,
    failed: stages
      .filter((stage) => stage.status === 'failed')
      .map((stage) => stage.title),
    stages: stages.map((stage) => ({
      title: stage.title,
      status: stage.status,
      attempts: stage.attempts,
    })),
    ...extra,
  };
}

(async () => {
  const target = await getPageTarget();
  const page = new CDP(target.webSocketDebuggerUrl);
  await page.ready;

  try {
    await page.send('Page.enable');
    await page.send('Network.enable');
    if (BASIC_AUTH) {
      await page.send('Network.setExtraHTTPHeaders', {
        headers: {
          Authorization: `Basic ${Buffer.from(BASIC_AUTH).toString('base64')}`,
        },
      });
    }
    await page.send('Page.navigate', { url: `${FRONTEND}${EXAMPLE_PATH}` });
    await sleep(6000);

    const provider = await page.eval(`(() => {
      const profiles = localStorage.getItem('velxio.ai.providers.v1');
      const single = localStorage.getItem('velxio.ai.provider.v1');
      return profiles || single || null;
    })()`);
    if (!provider) {
      console.error(
        'No AI provider configured in this browser. Open the AI panel and add one first.',
      );
      process.exit(2);
    }

    await page.eval(`(() => {
      const open = document.querySelector('[aria-label="Open your AI assistant"]');
      if (open) open.click();
      return true;
    })()`);
    await sleep(1000);

    const sent = await page.eval(`(() => {
      const textarea = document.querySelector('.collab-ai-composer textarea');
      if (!textarea) return false;
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value',
      ).set;
      setter.call(textarea, ${JSON.stringify(PROMPT)});
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      const send = [...document.querySelectorAll('.collab-ai-composer-actions button')]
        .find((button) => button.textContent.trim() === 'Send');
      if (!send || send.disabled) return false;
      send.click();
      return true;
    })()`);
    if (!sent) {
      console.error('Could not send the prompt: the AI panel is not ready.');
      process.exit(2);
    }

    const started = Date.now();
    let last = null;
    while (Date.now() - started < TIMEOUT_MS) {
      await sleep(5000);
      const raw = await page.eval(`(() => {
        const keys = Object.keys(localStorage).filter((key) =>
          key.startsWith('velxio.ai.plan.'),
        );
        if (keys.length === 0) return null;
        return localStorage.getItem(keys[keys.length - 1]);
      })()`);
      if (!raw) continue;
      try {
        last = JSON.parse(raw);
      } catch {
        continue;
      }
      const summary = report(last);
      process.stdout.write(
        `\r${summary.done}/${summary.total} stages` +
          (summary.failed.length ? ` failed: ${summary.failed.join(', ')}` : '') +
          '   ',
      );
      if (summary.failed.length > 0) break;
      if (summary.ok) break;
    }

    const lastMessage = await page.eval(`(() => {
      const nodes = document.querySelectorAll('.collab-ai-message');
      const last = nodes[nodes.length - 1];
      return last ? last.textContent.slice(0, 400) : '';
    })()`);
    const leds = await page.eval(
      `document.querySelectorAll('wokwi-led').length`,
    );

    const output = report(last, {
      leds,
      lastMessage,
      provider: provider.slice(0, 200),
      elapsedMs: Date.now() - started,
    });
    console.log('\n' + JSON.stringify(output, null, 2));
    page.close();
    process.exit(output.ok ? 0 : 1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    page.close();
    process.exit(2);
  }
})();
