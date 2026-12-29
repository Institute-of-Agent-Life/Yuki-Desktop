import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { pairUI, yukiFixture } from '../fixtures/backend'
import { category } from '../fixtures/navigation'
import { forwardProxy } from '../fixtures/forward-proxy'

// Real Work, Client API and connector protocol peer. B loses its answer ACK. A still
// sees the old pending callback, races with a different choice and then reconnects.
// One native response, no automatic POST, no attribution to the other device.
for (const role of ['work', 'owner'])
  test(
    'D4 two desktops racing on a native request settle only the original choice · ' + role,
    async () => {
      // Two fresh Electron profiles and a live connector precede the timed reconnect.
      test.slow()
      const owner = role === 'owner'
      const rig = await yukiFixture({ native: true })
      const first = await forwardProxy(rig.base, '/first')
      const second = await forwardProxy(rig.base, '/second')
      const a = await rig.launch('approval-a')
      const b = await rig.launch('approval-b')
      let success = false
      try {
        const pa = await a.firstWindow(),
          pb = await b.firstWindow()
        await pairUI(pa, first.base, await rig.code())
        await pairUI(pb, second.base, await rig.code())
        for (const page of [pa, pb]) {
          if (owner) {
            await page.keyboard.press('ControlOrMeta+,')
            await category(page, '這台電腦').click()
          } else await page.keyboard.press('ControlOrMeta+2')
        }
        const state = await rig.state()
        const setup = await fetch(rig.base + '/__test/native-permission', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: await rig.code(),
            ...(owner
              ? { guest: state.nonowner_pairing_code, grantee: state.nonowner_person_id }
              : {}),
          }),
        })
        expect(setup.status).toBe(200)
        const { work_id, permission_id } = (await setup.json()) as {
          work_id: string
          permission_id: string
        }
        const path = owner
          ? '/client/v1/agent-shares/requests/' + permission_id + '/answer'
          : '/client/v1/works/' + work_id + '/native-requests/' + permission_id + '/answer'
        const pending = [pa, pb].map((page) =>
          owner
            ? page.locator('[data-share-request]')
            : page
                .getByRole('region', { name: '需要你', exact: true })
                .locator('[data-native-request="' + permission_id + '"]'),
        )
        const allow = pending[0]!.getByRole('button', {
          name: owner ? '允許本回合' : 'accept',
          exact: true,
        })
        const decline = pending[1]!.getByRole('button', {
          name: owner ? '拒絕權限要求' : 'decline',
          exact: true,
        })
        for (const button of [allow, decline]) await expect(button).toBeVisible({ timeout: 20000 })
        if (owner)
          for (const page of [pa, pb])
            await expect(page.getByText('核對原生請求', { exact: false })).toHaveCount(0)
        const stream = '/client/v1/stream?works=active'
        expect(first.pauseActive(stream)).toBe(1)
        second.faults.loseNextSuffix = path
        await decline.click()
        if (owner) {
          await expect
            .poll(() =>
              second.calls.some(
                (x) => x.method === 'GET' && x.path.startsWith(path + '?request_id='),
              ),
            )
            .toBe(true)
          second.faults.holdReceipts = false
          second.disconnectStreams()
        }
        const submitted = owner ? '已回覆。' : '回答已交給 Local Codex。'
        await expect(pb.getByText(submitted, { exact: true }).first()).toBeVisible({
          timeout: 15000,
        })
        await expect(pending[1]!).toHaveCount(0)
        await allow.click({ timeout: 5000 })
        await expect(pending[0]!).toHaveCount(0)
        await expect(pa.getByText(submitted, { exact: true })).toHaveCount(0)
        const beforeDisconnect = first.calls.length
        first.disconnectStreams()
        const reopened = () =>
          first.calls.slice(beforeDisconnect).find((x) => x.method === 'GET' && x.path === stream)
        await expect.poll(reopened).toBeDefined()
        const posts = [first, second].map((proxy) =>
          proxy.calls.filter((x) => x.method === 'POST' && x.path === path),
        )
        for (const sent of posts) expect(sent).toHaveLength(1)
        const requestId = posts[1]![0]!.requestId
        expect(requestId).toBeTruthy()
        expect(second.lostStatuses).toEqual([200])
        expect(
          second.calls.some(
            (x) => x.method === 'GET' && x.path === path + '?request_id=' + requestId,
          ),
        ).toBe(true)
        const facts = await (await fetch(rig.base + '/__test/native-facts')).json()
        expect(facts.native_responses).toEqual([
          owner ? { permissions: {}, scope: 'turn' } : { decision: 'decline' },
        ])
        for (const [i, page] of [pa, pb].entries())
          await page.screenshot({
            animations: 'disabled',
            path: test.info().outputPath('device-' + i + '.png'),
          })
        await writeFile(
          test.info().outputPath('answers.json'),
          JSON.stringify(
            {
              posts,
              responses: facts.native_responses,
              lost: second.lostStatuses,
              reopened: reopened(),
            },
            null,
            2,
          ),
        )
        success = true
      } finally {
        await Promise.all([a.close().catch(() => {}), b.close().catch(() => {})])
        await Promise.all([first.close(), second.close()])
        await rig.close(success)
      }
    },
  )
