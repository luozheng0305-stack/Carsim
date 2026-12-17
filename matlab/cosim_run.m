function res = cosim_run(cfg)
%COSIM_RUN  One-call CarSim <-> Simulink co-simulation with result recovery.
%
%   res = COSIM_RUN(cfg) performs the whole chain:
%
%     1. COSIM_PREPARE   copy the run control closure, add the 6 import /
%                        28 export channel datasets, write simfile.sim
%     2. spawn a child MATLAB process that runs COSIM_RUN_WORKER
%                        (build model -> SIM -> read Results\LastRun.csv)
%     3. read result.json, or rebuild the result from the CarSim artifacts
%        when the child died in the S-Function teardown (known vs_sf.mexw64
%        heap corruption, see docs/COSIM_VERIFICATION.md)
%
%   Running the S-Function in a child process keeps the caller (this MATLAB,
%   an MCP server, a CI job) alive and lets it turn the crash into a warning.
%
%   cfg fields (all optional, see COSIM_PREPARE plus):
%       stopTime     1          Simulink StopTime [s]
%       rebuild      false      force a model rebuild
%       matlabExe    <matlabroot>\bin\matlab.exe   child interpreter
%       baseRunPar   ''         run control dataset (default: newest in Runs\)
%       datadir      C:\Users\luozh\Desktop\carsim_data
%       jobDir       <proj>\artifacts\cosim-<runId>
%       runId        timestamp based
%       samples      {'Time','Vx','Vy','AVz','Ay','Steer_SW'}
%
%   The returned struct is the worker payload, always enriched with:
%       ok, status, jobDir, runParPath, simfilePath, modelPath, blockPath,
%       csvPath, rows, channels, t0, t1, sampleValues, stoppedAtText, rtime,
%       elapsedSec, matlabExitCode, childOutput, warnings
%
%   See also COSIM_PREPARE, COSIM_RUN_WORKER, COSIM_COLLECT, COSIM_SELFTEST.

if nargin < 1 || isempty(cfg)
    cfg = struct();
end
cfg = local_defaults(cfg);

res = struct();
res.ok = false;
res.status = 'not_started';
res.jobDir = cfg.jobDir;
res.runParPath = '';
res.simfilePath = '';
res.modelPath = fullfile(cfg.modelDir, [cfg.modelName '.slx']);
res.blockPath = [cfg.modelName '/Mux6'];
res.csvPath = '';
res.logPath = '';
res.rows = 0;
res.channels = 0;
res.channelNames = {};
res.t0 = NaN;
res.t1 = NaN;
res.sampleValues = struct();
res.stoppedAtText = '';
res.rtime = NaN;
res.elapsedSec = 0;
res.matlabExitCode = NaN;
res.childOutput = '';
res.warnings = {};

t0 = tic;

%% 1. Co-simulation ready CarSim run
prep = cosim_prepare(cfg);
res.runParPath = prep.runParPath;
res.simfilePath = prep.simfilePath;
res.warnings = [res.warnings, prep.warnings];
if ~prep.ok
    res.status = 'prepare_failed';
    res.elapsedSec = toc(t0);
    return;
end

%% 2. Job description for the child process
cfg2 = cfg;
cfg2.simfilePath = prep.simfilePath;
cfg2.resultPath = fullfile(cfg.jobDir, 'result.json');
cfg2.modelDir = cfg.modelDir;
cfg2.modelName = cfg.modelName;
cfg2.samples = cfg.samples;
if exist(cfg2.resultPath, 'file') == 2
    delete(cfg2.resultPath);
end
jobPath = fullfile(cfg.jobDir, 'job.json');
cosim_write_json(jobPath, cfg2);

entryPath = fullfile(cfg.jobDir, 'worker_entry.m');
local_write_text(entryPath, { ...
    sprintf('addpath(''%s'');', fileparts(mfilename('fullpath'))), ...
    sprintf('cosim_run_worker(''%s'');', jobPath)});

%% 3. Child process
[exitCode, out] = local_spawn_matlab(cfg, entryPath);
res.matlabExitCode = exitCode;
res.childOutput = out;

%% 4. Result
child = cosim_read_json(cfg2.resultPath);
haveChild = ~isempty(child);

if haveChild
    res = local_merge(res, child);
end

artifacts = cosim_collect(struct( ...
    'resultsDir', fullfile(cfg.jobDir, 'Results'), ...
    'samples', {cfg.samples}));

if artifacts.ok
    res.csvPath = artifacts.csvPath;
    res.logPath = artifacts.logPath;
    res.rows = artifacts.rows;
    res.channels = artifacts.channels;
    res.channelNames = artifacts.channelNames;
    res.t0 = artifacts.t0;
    res.t1 = artifacts.t1;
    res.sampleValues = artifacts.sampleValues;
    res.stoppedAtText = artifacts.stoppedAtText;
    res.rtime = artifacts.rtime;
    if ~haveChild || ~child.ok
        res.warnings{end + 1} = 'CarSim results recovered from disk (the MATLAB child ended during S-Function teardown)';
    end
    res.ok = true;
    res.status = 'completed';
elseif haveChild
    res.ok = false;
    if ~isempty(res.status) && strcmp(res.status, 'running')
        res.status = 'crashed_before_results';
    end
else
    res.ok = false;
    res.status = 'failed';
    if ~isempty(out)
        res.warnings{end + 1} = 'MATLAB child produced no result.json; see childOutput';
    end
end

res.elapsedSec = toc(t0);
end

% ---------------------------------------------------------------------------
function [exitCode, out] = local_spawn_matlab(cfg, entryPath)
exe = cfg.matlabExe;
if exist(exe, 'file') ~= 2
    exe = fullfile(matlabroot, 'bin', 'matlab.exe');
end
if exist(exe, 'file') ~= 2
    exe = 'matlab';
end
code = sprintf('run(''%s'')', entryPath);
if verLessThan('matlab', '9.4')
    cmd = sprintf('"%s" -nosplash -nodesktop -r "%s" -wait', exe, code);
else
    cmd = sprintf('"%s" -batch "%s"', exe, code);
end
[exitCode, out] = system(cmd);
end

% ---------------------------------------------------------------------------
function res = local_merge(res, child)
fields = {'modelPath', 'blockPath', 'csvPath', 'logPath', 'rows', 'channels', ...
    't0', 't1', 'stoppedAtText', 'rtime', 'status', 'simError'};
for k = 1:numel(fields)
    if isfield(child, fields{k})
        v = child.(fields{k});
        if ~isempty(v)
            res.(fields{k}) = v;
        end
    end
end
if isfield(child, 'channelNames') && ~isempty(child.channelNames)
    res.channelNames = child.channelNames;
end
if isfield(child, 'sampleValues') && ~isempty(child.sampleValues)
    res.sampleValues = child.sampleValues;
end
if isfield(child, 'warnings') && ~isempty(child.warnings)
    w = child.warnings;
    if ischar(w)
        w = {w};
    end
    res.warnings = [res.warnings, w];
end
end

% ---------------------------------------------------------------------------
function local_write_text(p, lines)
fid = fopen(p, 'w');
if fid < 0
    error('cosim_run:write', 'cannot write %s', p);
end
cleanup = onCleanup(@() fclose(fid));
for k = 1:numel(lines)
    fprintf(fid, '%s\r\n', lines{k});
end
end

% ---------------------------------------------------------------------------
function cfg = local_defaults(cfg)
proj = fileparts(fileparts(mfilename('fullpath')));
if ~isfield(cfg, 'datadir') || isempty(cfg.datadir)
    cfg.datadir = 'C:\Users\luozh\Desktop\carsim_data';
end
if ~isfield(cfg, 'progDir') || isempty(cfg.progDir)
    cfg.progDir = 'C:\Program Files (x86)\CarSim2022.1_Prog';
end
if ~isfield(cfg, 'runId') || isempty(cfg.runId)
    cfg.runId = sprintf('cosim_%s', datestr(now, 'yyyymmdd_HHMMSS'));
end
if ~isfield(cfg, 'jobDir') || isempty(cfg.jobDir)
    cfg.jobDir = fullfile(proj, 'artifacts', ['cosim-' cfg.runId]);
end
if ~isfield(cfg, 'modelDir') || isempty(cfg.modelDir)
    cfg.modelDir = fullfile(proj, 'models');
end
if ~isfield(cfg, 'modelName') || isempty(cfg.modelName)
    cfg.modelName = 'carsim_cosim';
end
if ~isfield(cfg, 'stopTime') || isempty(cfg.stopTime)
    cfg.stopTime = 1;
end
if ~isfield(cfg, 'fixedStep') || isempty(cfg.fixedStep)
    cfg.fixedStep = 0.001;
end
if ~isfield(cfg, 'extModelStep') || isempty(cfg.extModelStep)
    cfg.extModelStep = cfg.fixedStep;
end
if ~isfield(cfg, 'rebuild')
    cfg.rebuild = false;
end
if ~isfield(cfg, 'openLoop')
    cfg.openLoop = true;
end
if ~isfield(cfg, 'samples') || isempty(cfg.samples)
    cfg.samples = {'Time', 'Vx', 'Vy', 'AVz', 'Ay', 'Steer_SW'};
end
if ~isfield(cfg, 'matlabExe') || isempty(cfg.matlabExe)
    cfg.matlabExe = '';
end
if ~isfield(cfg, 'baseRunPar')
    cfg.baseRunPar = '';
end
end
