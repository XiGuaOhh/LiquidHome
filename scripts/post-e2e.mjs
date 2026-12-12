import assert from 'node:assert/strict';

// Same public-read assertions on file, SQLite and local D1/R2.
export async function checkPublicPosts(anon, id, excerpt) {
    const api = '/admin/public-content.php?action=';
    const publicList = (await anon.request('GET', api + 'posts')).json().data;
    const post = publicList.find(p => p.id === id);
    assert.ok(post);
    const offset = publicList.indexOf(post);
    const page = (await anon.request('GET', api + 'posts&summary=1&limit=1&offset=' + offset)).json().data;
    assert.equal(page.length, 1);
    assert.equal(page[0].id, id);
    assert.equal(page[0].subtitle, excerpt);
    assert.ok(!('content' in page[0]) && !('content_md' in page[0]));
    const detail = (await anon.request('GET', api + 'post&id=' + encodeURIComponent(id))).json().data;
    assert.deepEqual(detail, post);
    const html = (await anon.request('GET', '/post.php?id=' + encodeURIComponent(id))).text();
    for (const tag of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
        assert.ok(html.includes(tag + ' content="' + excerpt + '"'), 'missing excerpt on ' + tag);
    }
    assert.ok(!html.includes('这篇帖子不存在或尚未公开。'));
    assert.equal((await anon.request('GET', api + 'post&id=no_such_post')).status, 404);
    assert.equal((await anon.request('GET', api + 'posts&summary=1&limit=999')).status, 422);
}
