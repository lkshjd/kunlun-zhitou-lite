const { registerGuarded } = require('./ipcGuard.cjs');
const { createReviewRuleStore } = require('../services/review/ruleStore.cjs');

function registerReviewRulesIpc(services) {
  registerGuarded('review:auto-evaluate', (_event, payload) =>
    require('../services/review/evaluateReview.cjs').evaluateReview(payload ?? {}, {
      app: services.app, config: services.configStore.load(),
    }));
  const store = createReviewRuleStore(services.app);
  registerGuarded('review:listRules', () => store.list());
  registerGuarded('review:saveRule', (_event, rule) => store.save(rule));
  registerGuarded('review:deleteRule', (_event, id) => store.remove(id));
}

module.exports = { registerReviewRulesIpc };
