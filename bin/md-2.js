#!/usr/bin/env node
'use strict';
require('../src/cli').main().catch((e) => {
  console.error(`error: ${e.message}`);
  process.exitCode = 1;
});
