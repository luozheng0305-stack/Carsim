function info = carsim_path_setup(opts)
%CARSIM_PATH_SETUP  Locate the CarSim Simulink interface and load its block library.
%
%   info = CARSIM_PATH_SETUP() adds
%       <CarSim program dir>\Programs\solvers\Matlab
%   to the MATLAB path, loads the library Solver_SF.slx (registration name
%   'CarSim S-Function', see slblocks.m) and reports every block the library
%   exposes together with the mex files it depends on.
%
%   info = CARSIM_PATH_SETUP(struct('casimRoot','D:\CarSim2022.1_Prog', ...
%                                   'verbose',true))
%
%   The CarSim S-function is never executed here, only resolved and loaded,
%   so this probe is safe to call on every MATLAB release.
%
%   Returned struct (field order is stable, values are ASCII):
%       ok            logical  - library resolved and loaded
%       casimRoot     char     - CarSim program directory that was used
%       sfunDir       char     - ...\Programs\solvers\Matlab
%       libraryFile   char     - absolute path of Solver_SF.slx
%       libraryLoaded logical  - load_system succeeded
%       blocks        cellstr  - S-Function blocks found in Solver_SF
%       mexFiles      cellstr  - vs_*.mexw64 files present in sfunDir
%       mexMissing    cellstr  - expected mex files that are absent
%       matlabRoot    char     - matlabroot of the running MATLAB
%       matlabVersion char     - version string of the running MATLAB
%       warnings      cellstr  - non fatal findings
%       notes         cellstr  - informational findings
%       elapsedSec    double
%
%   See also COSIM_BUILD, COSIM_RUN, COSIM_SELFTEST.

t0 = tic;
if nargin < 1 || isempty(opts)
    opts = struct();
end
opts = local_defaults(opts);
verbose = opts.verbose;

info = struct();
info.ok = false;
info.casimRoot = '';
info.sfunDir = '';
info.libraryFile = '';
info.libraryLoaded = false;
info.blocks = {};
info.mexFiles = {};
info.mexMissing = {};
info.matlabRoot = matlabroot;
info.matlabVersion = version;
info.warnings = {};
info.notes = {};
info.elapsedSec = 0;

%% 1. Resolve the CarSim program directory
roots = {};
if isfield(opts, 'casimRoot') && ~isempty(opts.casimRoot)
    roots{end + 1} = opts.casimRoot; %#ok<AGROW>
end
envRoot = getenv('CARSIM_PROG_DIR');
if ~isempty(envRoot)
    roots{end + 1} = envRoot; %#ok<AGROW>
end
roots{end + 1} = 'C:\Program Files (x86)\CarSim2022.1_Prog';
roots{end + 1} = 'C:\Program Files\CarSim2022.1_Prog';

casimRoot = '';
for k = 1:numel(roots)
    cand = roots{k};
    if exist(fullfile(cand, 'Programs', 'solvers', 'Matlab'), 'dir') == 7
        casimRoot = cand;
        break;
    end
end

if isempty(casimRoot)
    info.warnings{end + 1} = sprintf('CarSim program directory not found (tried %d candidates)', numel(roots));
    info.notes{end + 1} = 'Set CARSIM_PROG_DIR or pass opts.casimRoot to point at ...\CarSim2022.1_Prog';
    info.elapsedSec = toc(t0);
    if verbose
        local_print(info);
    end
    return;
end

sfunDir = fullfile(casimRoot, 'Programs', 'solvers', 'Matlab');
info.casimRoot = casimRoot;
info.sfunDir = sfunDir;

%% 2. Mex inventory (vs_sf is the S-Function implementation)
wanted = {'vs_sf', 'vs_sfv', 'vs_connect_sf2', 'vs_UDPRead', 'vs_UDPSend', 'VsSensor', 'RT_Enable'};
for k = 1:numel(wanted)
    hits = dir(fullfile(sfunDir, [wanted{k} '.mex*']));
    if isempty(hits)
        info.mexMissing{end + 1} = wanted{k}; %#ok<AGROW>
    else
        for h = 1:numel(hits)
            info.mexFiles{end + 1} = hits(h).name; %#ok<AGROW>
        end
    end
end
if ~isempty(info.mexMissing)
    info.warnings{end + 1} = sprintf('mex files missing for this platform: %s', strjoin(info.mexMissing, ', '));
end

%% 3. Make the interface visible and load the library
if isempty(strfind(path, sfunDir)) %#ok<STREMP>
    addpath(sfunDir);
    info.notes{end + 1} = 'added the CarSim Simulink interface folder to the MATLAB path';
end

libraryFile = '';
hits = dir(fullfile(sfunDir, 'Solver_SF.slx'));
if isempty(hits)
    hits = dir(fullfile(sfunDir, 'Solver_SF.mdl'));
end
if ~isempty(hits)
    libraryFile = fullfile(sfunDir, hits(1).name);
end
info.libraryFile = libraryFile;

if isempty(libraryFile)
    info.warnings{end + 1} = 'Solver_SF.slx/.mdl not found in the CarSim Simulink interface folder';
    info.elapsedSec = toc(t0);
    if verbose
        local_print(info);
    end
    return;
end

if isempty(which('Solver_SF'))
    info.notes{end + 1} = 'Solver_SF is not registered by name; loading the library by absolute path';
end

try
    load_system(libraryFile);
    info.libraryLoaded = true;
catch err
    info.warnings{end + 1} = sprintf('load_system(''%s'') failed: %s', libraryFile, err.message);
end

if info.libraryLoaded
    try
        blocks = find_system('Solver_SF', 'SearchDepth', 1, 'BlockType', 'S-Function');
        info.blocks = blocks(:)';
    catch err
        info.warnings{end + 1} = sprintf('find_system on Solver_SF failed: %s', err.message);
    end
    if isempty(info.blocks)
        info.warnings{end + 1} = 'Solver_SF loaded but exposes no S-Function block';
    end
end

info.ok = info.libraryLoaded && ~isempty(info.blocks);
info.elapsedSec = toc(t0);

% Release notes recorded from the real probes (see docs/COSIM_VERIFICATION.md):
%   - R2023b: the library loads and the block can be wired, but executing
%     vs_sf.mexw64 corrupts the MATLAB heap (0xC0000374) after the CarSim run.
%   - R2017b: same heap corruption.
% Use the .m test scripts in this folder to re-check a given release.
if info.ok
    info.notes{end + 1} = sprintf('MATLAB %s - CarSim S-Function library resolved (%d S-Function blocks)', version, numel(info.blocks));
end

if verbose
    local_print(info);
end
end

% ---------------------------------------------------------------------------
function opts = local_defaults(opts)
if ~isfield(opts, 'verbose')
    opts.verbose = false;
end
if ~isfield(opts, 'casimRoot')
    opts.casimRoot = '';
end
end

% ---------------------------------------------------------------------------
function local_print(info)
fprintf('carsim_path_setup\n');
fprintf('  ok            : %d\n', info.ok);
fprintf('  casimRoot     : %s\n', info.casimRoot);
fprintf('  sfunDir       : %s\n', info.sfunDir);
fprintf('  libraryLoaded : %d\n', info.libraryLoaded);
fprintf('  matlab        : %s (%s)\n', info.matlabVersion, info.matlabRoot);
fprintf('  elapsed       : %.3f s\n', info.elapsedSec);
for k = 1:numel(info.blocks)
    fprintf('  block         : %s\n', info.blocks{k});
end
for k = 1:numel(info.mexFiles)
    fprintf('  mex           : %s\n', info.mexFiles{k});
end
for k = 1:numel(info.warnings)
    fprintf('  WARNING       : %s\n', info.warnings{k});
end
end
