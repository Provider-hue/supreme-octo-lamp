const { runBirthdayCheck, runReengagementCheck } = require('../services/scheduler.service');

async function dailyJob(req, res, next) {
  try {
    const birthday = await runBirthdayCheck();
    const reengagement = await runReengagementCheck();
    return res.json({
      birthday,
      reengagement,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = { dailyJob };
