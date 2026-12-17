function info = cosim_prepare(cfg)
%COSIM_PREPARE  Materialise a co-simulation ready CarSim run (par tree + simfile).
%
%   info = COSIM_PREPARE(cfg) copies the PARSFILE closure of one CarSim Run
%   control dataset into the job folder with every nested reference rewritten
%   to an absolute path, then adds the co-simulation pieces on top:
%
%     * tstep = EXT_MODEL_STEP (default 0.001) and a matching iprint
%     * a "Models: Simulink" dataset (SIMULINK_MODEL_FILE, OPT_IO_*)
%     * an import dataset with the 6 S-Function inputs
%     * an export dataset with the 28 S-Function outputs
%     * simfile.sim with PORTS_IMP 1,6 / PORTS_EXP 1,28 / EXT_MODEL_STEP
%
%   Relative PARSFILE references are resolved against the CarSim data folder
%   (root database) first and against the including file second, exactly like
%   the VS Solver does for datasets stored in the database.
%
%   cfg fields (all optional):
%       baseRunPar   <datadir>\Runs\<a Run_*.par>   run control dataset
%       datadir      C:\Users\luozh\Desktop\carsim_data
%       progDir      C:\Program Files (x86)\CarSim2022.1_Prog
%       jobDir       <proj>\artifacts\cosim-<jobId>
%       runId        job id, used in dataset titles and the simfile
%       extModelStep 0.001     EXT_MODEL_STEP / tstep / fixed step [s]
%       iprint       25        CSV output interval in solver steps
%       imports      {6 IMP_* names}
%       exports      {28 CarSim channel names}
%       writeSimfile true
%
%   Returned struct:
%       ok, jobDir, runParPath, simfilePath, resultsDir, parFileCount,
%       imports, exports, extModelStep, iprint, warnings, elapsedSec
%
%   See also COSIM_BUILD, COSIM_RUN, COSIM_COLLECT.

t0 = tic;
if nargin < 1 || isempty(cfg)
    cfg = struct();
end
cfg = local_defaults(cfg);

info = struct();
info.ok = false;
info.jobDir = cfg.jobDir;
info.runParPath = '';
info.simfilePath = '';
info.resultsDir = fullfile(cfg.jobDir, 'Results');
info.parFileCount = 0;
info.imports = cfg.imports;
info.exports = cfg.exports;
info.extModelStep = cfg.extModelStep;
info.iprint = cfg.iprint;
info.warnings = {};
info.elapsedSec = 0;

if exist(cfg.baseRunPar, 'file') ~= 2
    info.warnings{end + 1} = sprintf('run control dataset not found: %s', cfg.baseRunPar);
    info.elapsedSec = toc(t0);
    return;
end
if exist(cfg.jobDir, 'dir') ~= 7
    mkdir(cfg.jobDir);
end
parRoot = fullfile(cfg.jobDir, 'par');
if exist(parRoot, 'dir') ~= 7
    mkdir(parRoot);
end
if exist(info.resultsDir, 'dir') ~= 7
    mkdir(info.resultsDir);
end

%% 1. Copy the par closure, rewriting every reference to an absolute path
map = containers.Map();
queue = {cfg.baseRunPar};
copied = 0;
warnings = {};
while ~isempty(queue)
    src = queue{1};
    queue(1) = [];
    if isKey(map, src)
        continue;
    end
    dst = local_target(parRoot, src, cfg.datadir);
    local_ensure_dir(fileparts(dst));
    map(src) = dst;
    copied = copied + 1;
    [lines, okRead] = local_read(src);
    if ~okRead
        warnings{end + 1} = sprintf('cannot read %s', src); %#ok<AGROW>
        continue;
    end
    for k = 1:numel(lines)
        line = lines{k};
        if isempty(line) || line(1) == '#'
            continue;
        end
        tok = regexp(line, '^[ \t]*PARSFILE[ \t]+([^ \t!]+)', 'tokens', 'once', 'ignorecase');
        if isempty(tok)
            continue;
        end
        resolved = local_resolve(tok{1}, src, cfg.datadir);
        if isempty(resolved)
            warnings{end + 1} = sprintf('unresolved PARSFILE "%s" in %s', tok{1}, src); %#ok<AGROW>
            continue;
        end
        dst2 = local_target(parRoot, resolved, cfg.datadir);
        lines{k} = sprintf('PARSFILE %s', dst2);
        if ~isKey(map, resolved)
            queue{end + 1} = resolved; %#ok<AGROW>
        end
    end
    local_write(dst, lines);
end
info.parFileCount = copied;
info.warnings = [info.warnings, warnings];

topPar = map(cfg.baseRunPar);

%% 2. Import / export / Simulink datasets
ioDir = fullfile(parRoot, 'IO_Channels', 'I_Channels');
ooDir = fullfile(parRoot, 'IO_Channels', 'O_Channels');
msDir = fullfile(parRoot, 'Models', 'Simulink');
local_ensure_dir(ioDir);
local_ensure_dir(ooDir);
local_ensure_dir(msDir);

impPar = fullfile(ioDir, 'Import_cosim.par');
expPar = fullfile(ooDir, 'Export_cosim.par');

impLines = { ...
    'PARSFILE', ...
    sprintf('#FullDataName I/O Channels: Import`%s Import (%d)`%s', cfg.runId, numel(cfg.imports), cfg.runId), ...
    '#MiscYellow0'};
for k = 1:numel(cfg.imports)
    impLines{end + 1} = sprintf('%s Replace 0.0', cfg.imports{k}); %#ok<AGROW>
end
impLines = [impLines, {'#ENDMYellow', ...
    sprintf('LOG_ENTRY Used Dataset: I/O Channels: Import; { %s } %s Import (%d)', cfg.runId, cfg.runId, numel(cfg.imports)), ...
    'END'}];
local_write(impPar, impLines);

expLines = { ...
    'PARSFILE', ...
    sprintf('#FullDataName I/O Channels: Export`%s Export (%d)`%s', cfg.runId, numel(cfg.exports), cfg.runId)};
for k = 1:numel(cfg.exports)
    expLines{end + 1} = sprintf('EXPORT %s', cfg.exports{k}); %#ok<AGROW>
end
expLines = [expLines, {'#MiscYellow0', ...
    sprintf('#Number of Selected Channels: %d', numel(cfg.exports)), ...
    '#ENDMYellow', ...
    sprintf('LOG_ENTRY Used Dataset: I/O Channels: Export; { %s } %s Export (%d)', cfg.runId, cfg.runId, numel(cfg.exports)), ...
    'END'}];
local_write(expPar, expLines);

modelFile = [cfg.modelName '.slx'];
msPar = fullfile(msDir, 'Simlink_cosim.par');
msLines = { ...
    'PARSFILE', ...
    sprintf('#FullDataName Models: Simulink`%s`%s', cfg.runId, cfg.runId), ...
    sprintf('SIMULINK_MODEL_FILE models\\%s', modelFile), ...
    'OPT_IO_SYNC_FM 0', ...
    'OPT_IO_UPDATE 0', ...
    'OPT_INT_METHOD 0', ...
    'OPT_ERROR_DIALOG 0', ...
    sprintf('*TSTEP %g', cfg.extModelStep), ...
    sprintf('*FREQ_MODEL %g', 1 / cfg.extModelStep), ...
    sprintf('*TSTEP_OUT %g', cfg.extModelStep * cfg.iprint), ...
    sprintf('*FREQ_OUT %g', 1 / (cfg.extModelStep * cfg.iprint)), ...
    sprintf('tstep %g', cfg.extModelStep), ...
    sprintf('iprint %d', cfg.iprint), ...
    '*MULTI_SOLVERS 0', ...
    sprintf('PARSFILE %s', impPar), ...
    sprintf('PARSFILE %s', expPar), ...
    sprintf('LOG_ENTRY Used Dataset: Models: Simulink; { %s } %s', cfg.runId, cfg.runId), ...
    'END'};
local_write(msPar, msLines);

%% 3. Patch the top level run control dataset
[lines, okRead] = local_read(topPar);
if ~okRead
    info.warnings{end + 1} = sprintf('cannot re-read %s', topPar);
    info.elapsedSec = toc(t0);
    return;
end
out = {};
inserted = false;
for k = 1:numel(lines)
    line = lines{k};
    if ~isempty(regexp(line, '^[ \t]*tstep[ \t]', 'once', 'ignorecase'))
        out{end + 1} = sprintf('tstep %g', cfg.extModelStep); %#ok<AGROW>
        continue;
    end
    if ~isempty(regexp(line, '^[ \t]*iprint[ \t]', 'once', 'ignorecase'))
        out{end + 1} = sprintf('iprint %d', cfg.iprint); %#ok<AGROW>
        continue;
    end
    if ~isempty(regexp(line, '^[ \t]*END[ \t]*$', 'once', 'ignorecase')) && ~inserted
        out{end + 1} = sprintf('PARSFILE %s', msPar); %#ok<AGROW>
        out{end + 1} = sprintf('#BlueLink99 Models: Simulink`%s`%s', cfg.runId, cfg.runId); %#ok<AGROW>
        inserted = true;
    end
    out{end + 1} = line; %#ok<AGROW>
end
local_write(topPar, out);
info.runParPath = topPar;

%% 4. simfile.sim
if cfg.writeSimfile
    info.simfilePath = local_write_simfile(cfg, topPar, info.resultsDir);
end

info.ok = true;
info.elapsedSec = toc(t0);
end

% ---------------------------------------------------------------------------
function simfilePath = local_write_simfile(cfg, topPar, resultsDir)
prefix = fullfile(resultsDir, 'LastRun');
lines = { ...
    'SIMFILE', ...
    sprintf('SET_MACRO $(ROOT_FILE_NAME)$ %s', cfg.runId), ...
    sprintf('SET_MACRO $(OUTPUT_PATH)$ %s', resultsDir), ...
    sprintf('SET_MACRO $(WORK_DIR)$ %s', local_trailing(cfg.datadir)), ...
    sprintf('SET_MACRO $(OUTPUT_FILE_PREFIX)$ %s', prefix), ...
    'FILEBASE $(OUTPUT_FILE_PREFIX)$', ...
    sprintf('INPUT %s', topPar), ...
    'INPUTARCHIVE $(OUTPUT_FILE_PREFIX)$_all.par', ...
    'ECHO $(OUTPUT_FILE_PREFIX)$_echo.par', ...
    'FINAL $(OUTPUT_FILE_PREFIX)$_end.par', ...
    'LOGFILE $(OUTPUT_FILE_PREFIX)$_log.txt', ...
    'ERDFILE $(OUTPUT_FILE_PREFIX)$.vs', ...
    sprintf('PROGDIR %s', local_trailing(cfg.progDir)), ...
    sprintf('DATADIR %s', local_trailing(cfg.datadir)), ...
    sprintf('RESOURCEDIR %s', local_trailing(fullfile(cfg.progDir, 'Resources'))), ...
    'PRODUCT_ID CarSim', ...
    sprintf('PRODUCT_VER %s', cfg.productVersion), ...
    'VEHICLE_CODE i_i', ...
    sprintf('EXT_MODEL_STEP %.8f', cfg.extModelStep), ...
    sprintf('PORTS_IMP 1,%d', numel(cfg.imports)), ...
    sprintf('PORTS_EXP 1,%d', numel(cfg.exports)), ...
    'END'};
simfilePath = fullfile(cfg.jobDir, 'simfile.sim');
local_write(simfilePath, lines);
end

% ---------------------------------------------------------------------------
function s = local_trailing(p)
s = p;
if ~isempty(s) && s(end) ~= '\' && s(end) ~= '/'
    s = [s '\'];
end
end

% ---------------------------------------------------------------------------
function dst = local_target(parRoot, src, datadir)
src = local_norm(src);
dd = local_norm(datadir);
prefix = dd;
if ~isempty(prefix) && prefix(end) ~= '\'
    prefix = [prefix '\'];
end
if numel(src) > numel(prefix) && strncmpi(src, prefix, numel(prefix))
    rel = src(numel(prefix) + 1:end);
    dst = fullfile(parRoot, rel);
else
    [~, name, ext] = fileparts(src);
    dst = fullfile(parRoot, '_external', [name ext]);
end
end

% ---------------------------------------------------------------------------
function resolved = local_resolve(ref, srcFile, datadir)
resolved = '';
if exist(ref, 'file') == 2
    resolved = ref;
    return;
end
cands = {fullfile(datadir, ref), fullfile(fileparts(srcFile), ref)};
for k = 1:numel(cands)
    if exist(cands{k}, 'file') == 2
        resolved = cands{k};
        return;
    end
end
end

% ---------------------------------------------------------------------------
function s = local_norm(p)
s = strrep(p, '/', '\');
end

% ---------------------------------------------------------------------------
function tf = local_newer(src, dst)
a = dir(src);
b = dir(dst);
tf = a.datenum > b.datenum;
end

% ---------------------------------------------------------------------------
function local_ensure_dir(p)
if exist(p, 'dir') ~= 7
    mkdir(p);
end
end

% ---------------------------------------------------------------------------
function [lines, ok] = local_read(p)
lines = {};
ok = false;
fid = fopen(p, 'r');
if fid < 0
    return;
end
c = onCleanup(@() fclose(fid));
raw = fread(fid, [1 Inf], '*char');
lines = regexp(raw, '\r\n|\n|\r', 'split');
if ~isempty(lines) && isempty(lines{end})
    lines(end) = [];
end
ok = true;
end

% ---------------------------------------------------------------------------
function local_write(p, lines)
fid = fopen(p, 'w');
if fid < 0
    error('cosim_prepare:write', 'cannot write %s', p);
end
c = onCleanup(@() fclose(fid));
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
if ~isfield(cfg, 'productVersion') || isempty(cfg.productVersion)
    cfg.productVersion = '2022.1';
end
if ~isfield(cfg, 'runId') || isempty(cfg.runId)
    cfg.runId = sprintf('cosim_%s', datestr(now, 'yyyymmdd_HHMMSS'));
end
if ~isfield(cfg, 'artifactsRoot') || isempty(cfg.artifactsRoot)
    % The CarSim S-function block mask rejects non-ASCII characters in its
    % SIMFILE parameter (Simulink:Parameters:InvParamSetting), so the job
    % directory must live on an ASCII-only path even when the project itself
    % sits under a Chinese directory.
    cfg.artifactsRoot = 'C:\carsim-mcp-artifacts';
    if exist(cfg.artifactsRoot, 'dir') ~= 7
        try
            mkdir(cfg.artifactsRoot);
        catch
            cfg.artifactsRoot = fullfile(proj, 'artifacts');
        end
    end
    if exist(cfg.artifactsRoot, 'dir') ~= 7
        cfg.artifactsRoot = fullfile(proj, 'artifacts');
    end
end
if ~isfield(cfg, 'jobDir') || isempty(cfg.jobDir)
    cfg.jobDir = fullfile(cfg.artifactsRoot, ['cosim-' cfg.runId]);
end
if ~isfield(cfg, 'baseRunPar') || isempty(cfg.baseRunPar)
    cfg.baseRunPar = local_default_runpar(cfg.datadir);
end
if ~isfield(cfg, 'extModelStep') || isempty(cfg.extModelStep)
    cfg.extModelStep = 0.001;
end
if ~isfield(cfg, 'iprint') || isempty(cfg.iprint)
    cfg.iprint = 25;
end
if ~isfield(cfg, 'imports') || isempty(cfg.imports)
    cfg.imports = {'IMP_STEER_SW', 'IMP_THROTTLE_ENGINE', 'IMP_PCON_BK', ...
        'IMP_GEAR_TRANS', 'IMP_CLUTCH_D1', 'IMP_MENGINE'};
end
if ~isfield(cfg, 'exports') || isempty(cfg.exports)
    cfg.exports = {'Vx', 'Vy', 'Vz', 'AVx', 'AVy', 'AVz', 'Ax', 'Ay', 'Az', ...
        'Yaw', 'Pitch', 'Roll', 'Xo', 'Yo', 'Zo', 'Beta', ...
        'Steer_SW', 'Steer_L1', 'Steer_R1', ...
        'Fx_L1', 'Fx_R1', 'Fy_L1', 'Fy_R1', 'Fz_L1', 'Fz_R1', ...
        'Kappa_L1', 'Alpha_L1', 'Station'};
end
if ~isfield(cfg, 'writeSimfile')
    cfg.writeSimfile = true;
end
if ~isfield(cfg, 'modelName') || isempty(cfg.modelName)
    cfg.modelName = 'carsim_cosim';
end
if ~isfield(cfg, 'modelDir') || isempty(cfg.modelDir)
    cfg.modelDir = fullfile(proj, 'models');
end
end

% ---------------------------------------------------------------------------
function p = local_default_runpar(datadir)
p = '';
runsDir = fullfile(datadir, 'Runs');
preferred = fullfile(runsDir, 'Run_moose_fwd50_50.par');
if exist(preferred, 'file') == 2
    p = preferred;
    return;
end
d = dir(fullfile(runsDir, 'Run_*.par'));
if isempty(d)
    return;
end
names = {d.name};
keep = ~cellfun(@(n) ~isempty(strfind(n, 'Run_coredev_')) || ...
    ~isempty(strfind(n, 'Run_cosim_')), names);
if any(keep)
    d = d(keep);
end
[~, idx] = max([d.datenum]);
p = fullfile(runsDir, d(idx).name);
end
