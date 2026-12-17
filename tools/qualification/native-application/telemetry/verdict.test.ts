import {expect,it} from 'vitest';
import {attemptVerdict,hostCheck,outcomeVerdict,overall,shouldRepeat} from './verdict.js';
const trials=(calibrations:readonly number[])=>calibrations.map((calibrationMs,index)=>({index,warmup:index<2,calibrationMs}));
it('keeps the unchanged five-percent verdict on a clean host',()=>{
 const host=hostCheck(trials([400,400,400,404,396,401,399,402,398,400]));expect(host.hostStable).toBe(true);
 expect(attemptVerdict(true,host.hostStable)).toBe('passed');expect(attemptVerdict(false,host.hostStable)).toBe('target-missed');
 expect(overall(['passed'])).toBe('passed');expect(overall(['target-missed'])).toBe('target-missed');
 expect(shouldRepeat(['passed'])).toBe(false);expect(shouldRepeat(['target-missed'])).toBe(false);expect(shouldRepeat(['failed'])).toBe(false);
});
it('treats exactly 10% over the measured median as clean and anything more as a slowed host',()=>{
 const edge=hostCheck(trials([400,400,400,400,400,400,400,400,400,440]));
 expect(edge).toMatchObject({medianMs:400,hostStable:true,slowIndices:[]});expect(edge.slowestPercent).toBeCloseTo(10);
 expect(hostCheck(trials([400,400,400,400,400,400,400,400,400,440.01]))).toMatchObject({hostStable:false,slowIndices:[9]});
 // Even count: the median is the mean of the middle two measured calibrations.
 expect(hostCheck(trials([1,1,300,300,300,300,500,500,500,500])).medianMs).toBe(400);
});
it('ignores the warm-up calibrations',()=>{
 expect(hostCheck(trials([4000,4000,400,400,400,400,400,400,400,400]))).toMatchObject({medianMs:400,hostStable:true});
 expect(hostCheck(trials([1,1,400,400,400,400,400,400,400,400]))).toMatchObject({medianMs:400,hostStable:true});
 expect(()=>hostCheck(trials([400,400]))).toThrow();
});
it('withholds pass and fail alike on a slowed host and repeats only once',()=>{
 expect(attemptVerdict(true,false)).toBe('inconclusive');expect(attemptVerdict(false,false)).toBe('inconclusive');
 expect(shouldRepeat(['inconclusive'])).toBe(true);expect(shouldRepeat(['inconclusive','inconclusive'])).toBe(false);
});
it('lets a clean repeat decide and fails an inconclusive repeat',()=>{
 expect(overall(['inconclusive','passed'])).toBe('passed');
 expect(overall(['inconclusive','target-missed'])).toBe('target-missed');
 expect(overall(['inconclusive','inconclusive'])).toBe('inconclusive-twice');
 expect(overall(['inconclusive','failed'])).toBe('failed');
});
it('fails sequences the driver cannot produce',()=>{
 expect(overall([])).toBe('failed');expect(overall(['inconclusive'])).toBe('failed');expect(overall(['failed'])).toBe('failed');
 expect(overall(['target-missed','passed'])).toBe('failed');expect(overall(['passed','passed'])).toBe('failed');
 expect(overall(['inconclusive','inconclusive','passed'])).toBe('failed');
});
it('reads an attempt verdict only from a cleaned-up measured outcome whose exit agrees',()=>{
 const row=(status:string,extra={})=>({status,phase:'evidence',cleanupVerified:true,...extra});
 expect(outcomeVerdict(row('passed'),0)).toBe('passed');expect(outcomeVerdict(row('target-missed'),1)).toBe('target-missed');
 expect(outcomeVerdict(row('inconclusive'),1)).toBe('inconclusive');
 expect(outcomeVerdict(row('passed'),1)).toBe('failed');expect(outcomeVerdict(row('inconclusive'),0)).toBe('failed');
 expect(outcomeVerdict(row('inconclusive'),null)).toBe('failed');expect(outcomeVerdict(row('passed'),null)).toBe('failed');
 expect(outcomeVerdict(row('inconclusive',{cleanupVerified:false}),1)).toBe('failed');
 expect(outcomeVerdict(row('inconclusive',{phase:'trials'}),1)).toBe('failed');
 expect(outcomeVerdict(row('failed'),1)).toBe('failed');expect(outcomeVerdict(null,0)).toBe('failed');expect(outcomeVerdict([],0)).toBe('failed');
});
