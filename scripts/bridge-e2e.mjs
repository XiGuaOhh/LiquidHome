import { createHmac, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

export async function checkBridge(admin, anon, csrf, secret) {
    await admin.request('POST', '/admin/api.php?action=save_content', {
        headers: { 'X-CSRF-Token': csrf },
        json: { vrc_public: true, vrc_settings: { show_heatmap: true, show_duration: true, stealth_mode: false } },
    });
    const beat = async fields => {
        const body = JSON.stringify({ display_name: 'Bridge', status: 'active', poll_interval_seconds: 1800, ...fields });
        const ts = String(Math.floor(Date.now() / 1000));
        const nonce = randomBytes(16).toString('hex');
        const signature = createHmac('sha256', secret).update(['LH-VRC-2', 'POST', '/admin/vrc-ingest.php', 'status', ts, nonce, body].join('\n')).digest('hex');
        const res = await anon.request('POST', '/admin/vrc-ingest.php', {
            body, headers: { 'Content-Type': 'application/json', 'X-VRC-Timestamp': ts, 'X-VRC-Nonce': nonce, 'X-VRC-Signature': signature },
        });
        assert.equal(res.status, 200, res.text().slice(0, 160));
        return (await anon.request('GET', '/admin/vrc-status.php')).json().data;
    };
    const before = await beat({ today_seconds: 0 });
    const yesterday = before.heatmap.at(-2);
    const packet = { today_seconds: 1800, previous_day: { date: yesterday.date, seconds: 60, delta: 60 } };
    const after = await beat(packet);
    assert.equal(after.profile.today_seconds, before.profile.today_seconds + 1800);
    assert.equal(after.heatmap.at(-2).seconds, yesterday.seconds + 60);
    assert.deepEqual((await beat(packet)).heatmap, after.heatmap);
    console.log('[PASS] F14 live delta, closing yesterday and repeated heartbeat');
}
