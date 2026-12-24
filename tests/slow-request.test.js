// A slow request is logged from a response 'finish' listener. Anything thrown
// there is an uncaught exception, which stops the production server.
const express = require('express');
const request = require('supertest');
const logger = require('../utils/logger');
const { requestTracker } = require('../middlewares/monitoring.middleware');

describe('Slow request logging', () => {
  const threshold = process.env.SLOW_QUERY_THRESHOLD;
  afterEach(() => {
    jest.restoreAllMocks();
    if (threshold === undefined) delete process.env.SLOW_QUERY_THRESHOLD;
    else process.env.SLOW_QUERY_THRESHOLD = threshold;
  });

  it('logs the slow request and does not throw', async () => {
    process.env.SLOW_QUERY_THRESHOLD = '5';
    const info = jest.spyOn(logger, 'info').mockImplementation(() => logger);
    const app = express();
    app.use(requestTracker);
    app.get('/slow', (req, res) => setTimeout(() => res.json({ ok: true }), 30));
    await request(app).get('/slow').expect(200);
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ type: 'SLOW_REQUEST', path: '/slow', method: 'GET' }));
  });

  it('every logger helper the code imports exists', () => {
    for (const name of ['logTransaction', 'logAdminActivity', 'logActivity', 'logUserActivity']) {
      expect(typeof logger[name]).toBe('function');
    }
  });
});
