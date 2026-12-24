// Windows PowerShell 5 can replace a whole non-ASCII field with literal '?' on a native pipe.
function encodingDamaged(value) {
  return /�|\?{4,}|"\?{2,}"/u.test(JSON.stringify(value));
}

module.exports = { encodingDamaged };
