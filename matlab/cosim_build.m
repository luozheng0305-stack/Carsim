function info = cosim_build(cfg)
%COSIM_BUILD  Create or refresh the CarSim <-> Simulink co-simulation model.
%
%   info = COSIM_BUILD(cfg) builds models\carsim_cosim.slx:
%
%       u01..u06 --> Mux6 --> [Solver_SF/CarSim S-Function] --> Demux28 --> y01..y28
%
%   The S-Function mask parameters are written explicitly (SIMFILE, Run_RTs,
%   vs_state_ind, StopMode_ind) and the model is configured for a fixed step
%   run whose step equals CarSim's EXT_MODEL_STEP (0.001 s by default).
%
%   cfg is a struct; every field is optional:
%       modelName    'carsim_cosim'          model/file name
%       modelDir     <proj>/models           folder that holds the .slx
%       simfilePath  <proj>/artifacts/...    CarSim simfile.sim for this run
%       stopTime     1                       Simulink StopTime [s]
%       fixedStep    0.001                   fixed step [s] = EXT_MODEL_STEP
%       inputNames   {'u01'...'u06'}         names of the 6 Inport blocks
%       outputNames  {'y01'...'y28'}         names of the 28 Outport blocks
%       rebuild      false                  force a full rebuild when true
%       openModel    false                  open the model window after build
%       sfunDir      ''                     override ...\Programs\solvers\Matlab
%       openLoop     true                   terminate the 28 outputs (see below)
%
%   openLoop=true keeps the 28 S-Function outputs on Terminator blocks. That is
%   the verified configuration: Simulink signal logging of the CarSim outputs
%   makes vs_sf.mexw64 crash during the run on this machine, while the CarSim
%   side still writes Results\LastRun.csv with every channel. Co-simulation
%   results are therefore always collected from the CarSim CSV (see
%   COSIM_COLLECT). Set openLoop=false only when you want Outport blocks to
%   inspect the 28 channels in Simulink and accept that risk.
%
%   Returned struct:
%       ok, modelPath, modelName, sfunctionPath, blockPath (Mux), portBlock,
%       ports (struct in/out), solver (struct type/solver/fixedStep/stopTime),
%       reused (logical), warnings, elapsedSec
%
%   The function is idempotent: with rebuild=false an existing model is loaded
%   and re-configured instead of being regenerated.
%
%   See also CARSIM_PATH_SETUP, COSIM_RUN, COSIM_COLLECT.

t0 = tic;
if nargin < 1 || isempty(cfg)
    cfg = struct();
end
cfg = local_defaults(cfg);

info = struct();
info.ok = false;
info.modelName = cfg.modelName;
info.modelPath = fullfile(cfg.modelDir, [cfg.modelName '.slx']);
info.sfunctionPath = '';
info.blockPath = [cfg.modelName '/' cfg.muxName];
info.portBlock = '';
info.ports = struct('in', numel(cfg.inputNames), 'out', numel(cfg.outputNames));
info.solver = struct('type', 'Fixed-step', 'solver', 'FixedStepDiscrete', ...
    'fixedStep', cfg.fixedStep, 'stopTime', cfg.stopTime);
info.reused = false;
info.warnings = {};
info.elapsedSec = 0;

%% 1. CarSim interface
pathInfo = carsim_path_setup(struct('casimRoot', cfg.casimRoot, 'verbose', false));
if ~isempty(cfg.sfunDir)
    addpath(cfg.sfunDir);
end
if ~pathInfo.ok
    info.warnings = [info.warnings, pathInfo.warnings];
    info.warnings{end + 1} = 'CarSim S-Function library is not available - cannot build the model';
    info.elapsedSec = toc(t0);
    return;
end

%% 2. Reuse or rebuild
mustBuild = cfg.rebuild;
if ~mustBuild && exist(info.modelPath, 'file') == 2
    try
        load_system(info.modelPath);
        if ~isempty(find_system(cfg.modelName, 'SearchDepth', 1, 'BlockType', 'S-Function'))
            info.reused = true;
        else
            mustBuild = true;
        end
    catch
        mustBuild = true;
    end
elseif ~mustBuild
    mustBuild = true;
end

if mustBuild
    bdclose(cfg.modelName);
    if exist(info.modelPath, 'file') == 2
        delete(info.modelPath);
    end
    if exist(cfg.modelDir, 'dir') ~= 7
        mkdir(cfg.modelDir);
    end
    info.reused = false;
    new_system(cfg.modelName);
    local_populate(cfg);
    save_system(cfg.modelName, info.modelPath);
else
    bdclose(cfg.modelName);
    load_system(info.modelPath);
end

%% 3. (Re)configure the run in every case
sf = [cfg.modelName '/' cfg.sfName];
if isempty(find_system(cfg.modelName, 'SearchDepth', 1, 'BlockType', 'S-Function'))
    info.warnings{end + 1} = sprintf('block %s is missing from the model', sf);
    info.elapsedSec = toc(t0);
    return;
end
if any(double(cfg.simfilePath) > 127)
    error('CARSIM_COSIM_ASCII_PATH', ...
        ['SIMFILE must be an ASCII-only path: the CarSim S-Function mask rejects ' ...
         'non-ASCII characters (Simulink:Parameters:InvParamSetting): %s'], cfg.simfilePath);
end
set_param(sf, 'SIMFILE', cfg.simfilePath);
set_param(sf, 'Run_RTs', 'off');
set_param(sf, 'vs_state_ind', 'Run');
set_param(sf, 'StopMode_ind', 'Vehicle Model');

set_param(cfg.modelName, 'SolverType', 'Fixed-step');
set_param(cfg.modelName, 'Solver', 'FixedStepDiscrete');
set_param(cfg.modelName, 'FixedStep', num2str(cfg.fixedStep));
set_param(cfg.modelName, 'StartTime', '0');
set_param(cfg.modelName, 'StopTime', num2str(cfg.stopTime));
set_param(cfg.modelName, 'SaveOutput', 'off');
set_param(cfg.modelName, 'SaveTime', 'off');
set_param(cfg.modelName, 'PreLoadFcn', sprintf('addpath(''%s'');', pathInfo.sfunDir));
save_system(cfg.modelName);

info.sfunctionPath = sf;
info.portBlock = [cfg.modelName '/' cfg.muxName];
info.ok = true;
info.elapsedSec = toc(t0);

if cfg.openModel
    open_system(cfg.modelName);
end
end

% ---------------------------------------------------------------------------
function local_populate(cfg)
% Wires u01..u06 -> Mux -> CarSim S-Function -> Demux -> y01..y28 (or terminators).
m = cfg.modelName;
nIn = numel(cfg.inputNames);
nOut = numel(cfg.outputNames);

add_block('simulink/Signal Routing/Mux', [m '/' cfg.muxName], ...
    'Inputs', num2str(nIn), 'Position', [220 100 225 100 + 55 * max(nIn, 1)]);
add_block(['Solver_SF/' cfg.sfunBlock], [m '/' cfg.sfName], ...
    'Position', [290 150 420 370]);
add_block('simulink/Signal Routing/Demux', [m '/' cfg.demuxName], ...
    'Outputs', num2str(nOut), 'Position', [470 100 475 100 + 12 * max(nOut, 1)]);

for i = 1:nIn
    add_block('built-in/Inport', [m '/' cfg.inputNames{i}], ...
        'Position', [120 90 + 55 * i 150 105 + 55 * i]);
    add_line(m, sprintf('%s/1', cfg.inputNames{i}), sprintf('%s/%d', cfg.muxName, i));
end
add_line(m, sprintf('%s/1', cfg.muxName), sprintf('%s/1', cfg.sfName));
add_line(m, sprintf('%s/1', cfg.sfName), sprintf('%s/1', cfg.demuxName));

for i = 1:nOut
    if cfg.openLoop
        name = sprintf('term%02d', i);
        add_block('simulink/Sinks/Terminator', [m '/' name], ...
            'Position', [530 80 + 12 * i 550 94 + 12 * i]);
    else
        name = cfg.outputNames{i};
        add_block('built-in/Outport', [m '/' name], ...
            'Position', [530 80 + 12 * i 560 94 + 12 * i]);
    end
    add_line(m, sprintf('%s/%d', cfg.demuxName, i), sprintf('%s/1', name));
end
end

% ---------------------------------------------------------------------------
function cfg = local_defaults(cfg)
if ~isfield(cfg, 'modelName') || isempty(cfg.modelName)
    cfg.modelName = 'carsim_cosim';
end
if ~isfield(cfg, 'modelDir') || isempty(cfg.modelDir)
    cfg.modelDir = fullfile(fileparts(fileparts(mfilename('fullpath'))), 'models');
end
if ~isfield(cfg, 'simfilePath') || isempty(cfg.simfilePath)
    cfg.simfilePath = 'simfile.sim';
end
if ~isfield(cfg, 'stopTime') || isempty(cfg.stopTime)
    cfg.stopTime = 1;
end
if ~isfield(cfg, 'fixedStep') || isempty(cfg.fixedStep)
    cfg.fixedStep = 0.001;
end
if ~isfield(cfg, 'inputNames') || isempty(cfg.inputNames)
    cfg.inputNames = arrayfun(@(i) sprintf('u%02d', i), 1:6, 'UniformOutput', false);
end
if ~isfield(cfg, 'outputNames') || isempty(cfg.outputNames)
    cfg.outputNames = arrayfun(@(i) sprintf('y%02d', i), 1:28, 'UniformOutput', false);
end
if ~isfield(cfg, 'rebuild')
    cfg.rebuild = false;
end
if ~isfield(cfg, 'openModel')
    cfg.openModel = false;
end
if ~isfield(cfg, 'openLoop')
    cfg.openLoop = true;
end
if ~isfield(cfg, 'sfunDir')
    cfg.sfunDir = '';
end
if ~isfield(cfg, 'casimRoot')
    cfg.casimRoot = '';
end
if ~isfield(cfg, 'library')
    cfg.library = 'Solver_SF';
end
if ~isfield(cfg, 'sfunBlock')
    cfg.sfunBlock = 'CarSim S-Function';
end
if ~isfield(cfg, 'sfName')
    cfg.sfName = 'SF';
end
if ~isfield(cfg, 'muxName')
    cfg.muxName = sprintf('Mux%d', numel(cfg.inputNames));
end
if ~isfield(cfg, 'demuxName')
    cfg.demuxName = sprintf('Demux%d', numel(cfg.outputNames));
end
end
