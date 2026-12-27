'use strict';

const { Worker, isMainThread, parentPort } = require('node:worker_threads');

if (!isMainThread) {
    const { runPipeline, prepareArticles, finishPipeline, rankNews, normalizeArticle } = require('./pipeline');
    const { triageKey } = require('./llm-triage');
    const jobs = new Map([
        ['preliminary', (raw, now) => { const { situations, audit } = runPipeline(raw, { now }); return { situations, audit }; }],
        ['prepare', prepareArticles],
        ['finish', finishPipeline],
        ['keys', (news, now) => news.filter(item => !item._triage).map(item => {
            const a = normalizeArticle(item, now);
            return triageKey(a);
        })],
        ['rank', (news, situations, now, hits) =>
            rankNews(news, situations, now, { triageLookup: (_, a) => hits.get(triageKey(a)) }).slice(0, 100)],
    ]);
    parentPort.on('message', ({ id, task, args }) => {
        try {
            parentPort.postMessage({ id, result: jobs.get(task)(...args) });
        } catch (error) {
            parentPort.postMessage({ id, error });
        }
    });
}

// One CPU worker per server. SQLite and provider calls stay on the owner thread.
function createRunner() {
    let worker, closed = false, serial = 0;
    const pending = new Map();
    const timings = {};
    function stop(current, error) {
        if (worker !== current) return;
        worker = null;
        for (const job of pending.values()) job.reject(error);
        pending.clear();
    }
    function launch() {
        const current = new Worker(__filename);
        current.on('message', ({ id, error, result }) => {
            const job = pending.get(id);
            if (!job) return;
            pending.delete(id);
            timings[job.task] = Math.round(performance.now() - job.start);
            if (error) job.reject(error);
            else job.resolve(result);
        });
        current.on('error', error => stop(current, error));
        current.on('exit', code => stop(current, new Error('Scan worker exited ' + code)));
        return current;
    }
    return {
        timings,
        run(task, ...args) {
            return new Promise((resolve, reject) => {
                if (closed) return reject(new Error('Scan runner closed'));
                worker ||= launch();
                const id = ++serial;
                worker.postMessage({ id, task, args });
                pending.set(id, { task, resolve, reject, start: performance.now() });
            });
        },
        close() {
            closed = true;
            if (!worker) return;
            const current = worker;
            stop(current, new Error('Scan runner closed'));
            return current.terminate();
        },
    };
}
module.exports = { createRunner };
