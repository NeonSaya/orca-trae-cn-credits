import { defineCheck } from 'orca/testing'
export default defineCheck({
  normal: { settings: { refreshMinutes: 10, lowBalance: 100 } },
  manual: { settings: { refreshMinutes: 0, lowBalance: 0 } }
})
