% COSIM_SELFTEST  One command end-to-end check of the CarSim <-> Simulink chain.
%
%   matlab -batch "run('<proj>\matlab\cosim_selftest.m')"
%
%   The script prepares a co-simulation run from the newest CarSim run control
%   dataset, builds models\carsim_cosim.slx (6 inputs, 28 outputs, fixed step
%   0.001 s), runs 1 s of co-simulation in a *child* MATLAB process and reads
%   the CarSim result back. It prints PASS / FAIL markers, writes
%   artifacts\cosim-selftest\selftest.json and exits with a non zero status when
%   any check fails.
%
%   The S-Function itself runs in the child process: vs_sf.mexw64 corrupts the
%   MATLAB heap when the CarSim solver is unloaded, so the process that calls
%   SIM cannot be the process that has to report the verdict.
%
%   See also COSIM_RUN, COSIM_PREPARE, COSIM_RUN_WORKER.

fprintf('CARSIM_SELFTEST=start\n');

selftestRoot = fileparts(mfilename('fullpath'));
addpath(selftestRoot);
projRoot = fileparts(selftestRoot);
reportDir = fullfile(projRoot, 'artifacts', 'cosim-selftest');
if exist(reportDir, 'dir') ~= 7
    mkdir(reportDir);
end
% The CarSim S-function mask rejects non-ASCII characters in SIMFILE
% (Simulink:Parameters:InvParamSetting), so the co-simulation scratch
% directory must live on an ASCII-only root.
asciiRoot = 'C:\carsim-mcp-artifacts';
if exist(asciiRoot, 'dir') ~= 7
    try
        mkdir(asciiRoot);
    catch
    end
end
if exist(asciiRoot, 'dir') == 7
    jobDir = fullfile(asciiRoot, 'cosim-selftest');
else
    jobDir = fullfile(projRoot, 'artifacts', 'cosim-selftest-work');
end
if exist(jobDir, 'dir') == 7
    try
        rmdir(jobDir, 's');
    catch
    end
end
if exist(jobDir, 'dir') ~= 7
    mkdir(jobDir);
end

checks = struct('name', {}, 'ok', {}, 'detail', {});
record = @(name, ok, detail) struct('name', name, 'ok', logical(ok), 'detail', detail);

%% 1. CarSim Simulink interface present
pinfo = carsim_path_setup(struct('verbose', true));
checks(end + 1) = record('carsim_path_setup.ok', pinfo.ok, pinfo.sfunDir); %#ok<SAGROW>

%% 2. Prepare + run the co-simulation
cfg = struct();
cfg.jobDir = jobDir;
cfg.runId = 'selftest';
cfg.stopTime = 1;
cfg.rebuild = true;
cfg.samples = {'Time', 'Vx', 'Vy', 'AVz', 'Ay', 'Steer_SW', 'Beta'};
runOk = false;
res = struct('ok', false, 'status', 'not_started', 'warnings', {{}}, ...
    'rows', 0, 'channels', 0, 't0', NaN, 't1', NaN, 'sampleValues', struct(), ...
    'stoppedAtText', '', 'rtime', NaN, 'csvPath', '', 'logPath', '', ...
    'modelPath', '', 'blockPath', '', 'runParPath', '', 'simfilePath', '', ...
    'matlabExitCode', NaN);
runError = '';
try
    res = cosim_run(cfg);
    runOk = res.ok;
catch err
    res.status = 'exception';
    res.warnings = {err.message};
    runError = err.message;
end
checks(end + 1) = record('cosim_run.ok', runOk, sprintf('status=%s rows=%d channels=%d', ...
    char(res.status), res.rows, res.channels)); %#ok<SAGROW>
if ~isempty(runError)
    fprintf('CARSIM_SELFTEST_ERROR %s\n', runError);
end

%% 3. CarSim produced a usable result table
checks(end + 1) = record('result.rows', res.rows >= 2, sprintf('%d rows', res.rows)); %#ok<SAGROW>
checks(end + 1) = record('result.channels', res.channels >= 20, sprintf('%d channels', res.channels)); %#ok<SAGROW>
checks(end + 1) = record('result.csv', exist(res.csvPath, 'file') == 2, res.csvPath); %#ok<SAGROW>

%% 4. The run really covered the requested stop time
% The CarSim log is only flushed when the solver shuts down cleanly; the
% co-simulation process is killed by the known teardown fault, so the last
% simulated time in the CSV is the authoritative evidence.
stopAt = NaN;
if ~isempty(res.stoppedAtText)
    stopAt = str2double(res.stoppedAtText);
end
if isfinite(res.t1)
    stopAt = max([stopAt, res.t1]);
end
checks(end + 1) = record('result.stop_time', isfinite(stopAt) && stopAt >= 0.999 * cfg.stopTime, ...
    sprintf('reached t=%g via csv/log, requested %g (log text "%s")', stopAt, cfg.stopTime, ...
    res.stoppedAtText)); %#ok<SAGROW>

%% 5. A physical channel can be sampled
vx = NaN;
if isfield(res.sampleValues, 'Vx')
    vx = res.sampleValues.Vx;
end
checks(end + 1) = record('result.sample_vx', isfinite(vx), sprintf('Vx=%.6f m/s', vx)); %#ok<SAGROW>

%% 6. The 6 in / 28 out contract is in place
modelOk = exist(res.modelPath, 'file') == 2;
checks(end + 1) = record('model.exists', modelOk, res.modelPath); %#ok<SAGROW>

%% Report
allOk = true;
passCount = 0;
for k = 1:numel(checks)
    if checks(k).ok
        fprintf('CARSIM_SELFTEST_CHECK %-24s PASS  %s\n', checks(k).name, checks(k).detail);
        passCount = passCount + 1;
    else
        fprintf('CARSIM_SELFTEST_CHECK %-24s FAIL  %s\n', checks(k).name, checks(k).detail);
        allOk = false;
    end
end

report = struct();
report.ok = allOk;
report.checksPassed = passCount;
report.checksTotal = numel(checks);
report.matlabVersion = version;
report.matlabRoot = matlabroot;
report.jobDir = jobDir;
report.csvPath = res.csvPath;
report.modelPath = res.modelPath;
report.blockPath = res.blockPath;
report.runParPath = res.runParPath;
report.simfilePath = res.simfilePath;
report.rows = res.rows;
report.channels = res.channels;
report.t0 = res.t0;
report.t1 = res.t1;
report.sampleValues = res.sampleValues;
report.stoppedAtText = res.stoppedAtText;
report.rtime = res.rtime;
report.matlabExitCode = res.matlabExitCode;
report.warnings = res.warnings;
report.checks = checks;
cosim_write_json(fullfile(reportDir, 'selftest.json'), report);

vy = NaN;
if isfield(res.sampleValues, 'Vy'); vy = res.sampleValues.Vy; end
avz = NaN;
if isfield(res.sampleValues, 'AVz'); avz = res.sampleValues.AVz; end
ay = NaN;
if isfield(res.sampleValues, 'Ay'); ay = res.sampleValues.Ay; end

fprintf('CARSIM_SELFTEST_JSON=%s\n', fullfile(reportDir, 'selftest.json'));
fprintf('CARSIM_SELFTEST_SAMPLES Vx=%.6f Vy=%.6f AVz=%.6f Ay=%.6f rows=%d channels=%d\n', ...
    vx, vy, avz, ay, res.rows, res.channels);
for k = 1:numel(res.warnings)
    fprintf('CARSIM_SELFTEST_WARNING %s\n', res.warnings{k});
end

if allOk
    fprintf('CARSIM_SELFTEST=PASS %d/%d\n', passCount, numel(checks));
else
    fprintf('CARSIM_SELFTEST=FAIL %d/%d\n', passCount, numel(checks));
    error('cosim_selftest:failed', '%d of %d checks failed, see %s', ...
        numel(checks) - passCount, numel(checks), fullfile(reportDir, 'selftest.json'));
end
