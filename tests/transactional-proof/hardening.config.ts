/// <reference types="node" />
import { defineConfig } from '@playwright/test'
export default defineConfig({testDir:'.',testMatch:'hardening.check.ts',timeout:90000,workers:1,retries:0,outputDir:process.env.HARDENING_OUTPUT, use:{headless:true,launchOptions:{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}}})
