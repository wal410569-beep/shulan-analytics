'use strict';

const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('shulanDesktop', {
  isElectron: true,
  platform: process.platform,
  appVersion: '1.0.0',
});
