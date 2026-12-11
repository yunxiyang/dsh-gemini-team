import { describe, expect, it } from 'vitest'
import { parseCastorReportText } from '../src/client/agent-network/castor-report.ts'

describe('castor report rendering', () => {
  it('extracts a middle report without the protocol header', () => {
    expect(parseCastorReportText('Castor report-msg\n\n## 结果\n\n| A | B |')).toEqual({
      kind: 'report-msg',
      text: '## 结果\n\n| A | B |',
    })
  })

  it('extracts a final report after a waiting-user relay prefix', () => {
    expect(parseCastorReportText(
      'Agent castor sent a message: Castor report-close (result)\n\n**完成**',
    )).toEqual({
      kind: 'report-close',
      outcome: 'result',
      text: '**完成**',
    })
  })

  it('leaves unrelated agent messages alone', () => {
    expect(parseCastorReportText('Team report-msg\n\n架构团队报告')).toBeNull()
  })
})
