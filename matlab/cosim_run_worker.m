function res = cosim_run_worker(cfg)
%COSIM_RUN_WORKER  Build the model, run one CarSim <-> Simulink co-simulation.
%
%   res = COSIM_RUN_WORKER(cfg) is the process that actually loads the model
%   and calls SIM. It is meant to be started in its own MATLAB process, because
%   vs_sf.mexw64 corrupts the MATLAB heap on this machine *after* the CarSim
%   solver has finished (see docs/COSIM_VERIFICATION.md): the calling process
%   must not be the one that loads the S-Function.
%
%   cfg is a struct or the path of a JSON file with these fields:
%       jobDir        <proj>\artifacts\cosim-<jobId>
%       modelDir      <proj>\models
%       modelName     'carsim_cosim'
%       simfilePath   <jobDir>\simfile.sim
%       stopTime      1
%       fixedStep     0.001
%       rebuild       false
%       openLoop      true
%       samples       {'Time','Vx',...}
%       resultPath    <jobDir>\result.json
%
%   The worker writes result.json twice: once with status 'running' before the
%   simulation starts (so a crashed process still leaves evidence) and once
%   with the final payload after the CarSim CSV has been read back.
%
%   Returned struct mirrors result.json:
%       ok, status, modelPath, modelName, sfunctionPath, blockPath, simfilePath,
%       csvPath, logPath, rows, channels, channelNames, t0, t1, sampleValues,
%       stoppedAtText, rtime, stopTime, fixedStep, solver, elapsedSec, simError,
%       warnings, matlabVersion, matlabRoot, finishedAt
%
%   See also COSIM_RUN, COSIM_COLLECT, COSIM_BUILD.

if ischar(cfg)
    cfg = cosim_read_json(cfg);
end
cfg = local_defaults(cfg);

res = struct();
res.ok = false;
res.status = 'running';
res.modelName = cfg.modelName;
res.modelPath = fullfile(cfg.modelDir, [cfg.modelName '.slx']);
res.sfunctionPath = '';
res.blockPath = [cfg.modelName '/Mux6'];
res.simfilePath = cfg.simfilePath;
res.csvPath = fullfile(cfg.jobDir, 'Results', 'LastRun.csv');
res.logPath = fullfile(cfg.jobDir, 'Results', 'LastRun_log.txt');
res.rows = 0;
res.channels = 0;
res.channelNames = {};
res.t0 = NaN;
res.t1 = NaN;
res.sampleValues = struct();
res.stoppedAtText = '';
res.rtime = NaN;
res.stopTime = cfg.stopTime;
res.fixedStep = cfg.fixedStep;
res.solver = 'FixedStepDiscrete';
res.elapsedSec = 0;
res.simError = '';
res.warnings = {};
res.matlabVersion = version;
res.matlabRoot = matlabroot;
res.finishedAt = '';

if exist(cfg.jobDir, 'dir') ~= 7
    mkdir(cfg.jobDir);
end
if exist(fullfile(cfg.jobDir, 'Results'), 'dir') ~= 7
    mkdir(fullfile(cfg.jobDir, 'Results'));
end
cosim_write_json(cfg.resultPath, res);

t0 = tic;

%% 1. Model
try
    binfo = cosim_build(cfg);
    res.modelPath = binfo.modelPath;
    res.sfunctionPath = binfo.sfunctionPath;
    res.blockPath = binfo.blockPath;
    res.warnings = [res.warnings, binfo.warnings];
    if ~binfo.ok
        res.status = 'build_failed';
        res.elapsedSec = toc(t0);
        res.finishedAt = datestr(now, 'yyyy-mm-dd HH:MM:SS');
        cosim_write_json(cfg.resultPath, res);
        return;
    end
catch err
    res.status = 'build_failed';
    res.simError = sprintf('cosim_build: %s', err.message);
    res.elapsedSec = toc(t0);
    res.finishedAt = datestr(now, 'yyyy-mm-dd HH:MM:SS');
    cosim_write_json(cfg.resultPath, res);
    return;
end

%% 2. Simulation
simError = '';
try
    sim(cfg.modelName);
catch err
    simError = err.message;
end
res.elapsedSec = toc(t0);
res.simError = simError;

%% 3. Results written by the CarSim solver
col = cosim_collect(struct('resultsDir', fullfile(cfg.jobDir, 'Results'), ...
    'samples', {cfg.samples}));
res.csvPath = col.csvPath;
res.logPath = col.logPath;
res.rows = col.rows;
res.channels = col.channels;
res.channelNames = col.channelNames;
res.t0 = col.t0;
res.t1 = col.t1;
res.sampleValues = col.sampleValues;
res.stoppedAtText = col.stoppedAtText;
res.rtime = col.rtime;
res.warnings = [res.warnings, col.warnings];

res.ok = col.ok && isempty(simError);
if res.ok
    res.status = 'completed';
elseif col.ok
    res.status = 'completed_with_sim_error';
else
    res.status = 'failed';
end
res.finishedAt = datestr(now, 'yyyy-mm-dd HH:MM:SS');
cosim_write_json(cfg.resultPath, res);
end

% ---------------------------------------------------------------------------
function cfg = local_defaults(cfg)
proj = fileparts(fileparts(mfilename('fullpath')));
if ~isfield(cfg, 'jobDir') || isempty(cfg.jobDir)
    cfg.jobDir = fullfile(proj, 'artifacts', 'cosim-manual');
end
if ~isfield(cfg, 'modelDir') || isempty(cfg.modelDir)
    cfg.modelDir = fullfile(proj, 'models');
end
if ~isfield(cfg, 'modelName') || isempty(cfg.modelName)
    cfg.modelName = 'carsim_cosim';
end
if ~isfield(cfg, 'simfilePath') || isempty(cfg.simfilePath)
    cfg.simfilePath = fullfile(cfg.jobDir, 'simfile.sim');
end
if ~isfield(cfg, 'stopTime') || isempty(cfg.stopTime)
    cfg.stopTime = 1;
end
if ~isfield(cfg, 'fixedStep') || isempty(cfg.fixedStep)
    cfg.fixedStep = 0.001;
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
if ~isfield(cfg, 'resultPath') || isempty(cfg.resultPath)
    cfg.resultPath = fullfile(cfg.jobDir, 'result.json');
end
if ~isfield(cfg, 'casimRoot')
    cfg.casimRoot = '';
end
if ~isfield(cfg, 'sfunDir')
    cfg.sfunDir = '';
end
end
