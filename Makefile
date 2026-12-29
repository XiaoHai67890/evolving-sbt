.PHONY: v03-vectors v03-regenerate v03-deps

M0_DIR := tools/v03
M0_DEPS := $(M0_DIR)/node_modules/.m0-deps

v03-vectors: $(M0_DEPS)
	node $(M0_DIR)/vectors.mjs
	node --test --test-reporter=spec $(M0_DIR)/*.test.mjs
	forge fmt --check spec/v03/IPrivateAdmission.sol test/v03/M0Vectors.t.sol
	forge test --match-path test/v03/M0Vectors.t.sol -vv

v03-regenerate: $(M0_DEPS)
	node $(M0_DIR)/vectors.mjs --write

v03-deps: $(M0_DEPS)

$(M0_DEPS): $(M0_DIR)/package.json $(M0_DIR)/package-lock.json
	npm ci --prefix $(M0_DIR) --ignore-scripts --no-fund --no-audit
	touch $@

.PHONY: v03-state v03-all

M1_DIR := wallet/v03
M1_DEPS := $(M1_DIR)/node_modules/.m1-deps

$(M1_DEPS): $(M1_DIR)/package.json $(M1_DIR)/package-lock.json
	npm ci --prefix $(M1_DIR) --ignore-scripts --no-fund --no-audit
	touch $@

v03-state: v03-deps $(M1_DEPS)
	node tools/state/parameters.mjs
	forge fmt --check
	forge build --sizes
	node tools/state/production.mjs
	forge test -vvv
	npm --prefix $(M1_DIR) run typecheck
	npm --prefix $(M1_DIR) test
	node --experimental-strip-types $(M1_DIR)/measure.mjs

v03-all:
	$(MAKE) v03-vectors
	$(MAKE) v03-state
	forge script script/Demo.s.sol:Demo
	forge script script/DemoV02.s.sol:DemoV02
	python3 -B -m unittest discover -s test -p 'test_check_admission.py'

.PHONY: v03-proofs v03-compare

M2_DIR := tools/v03/m2
M2_DEPS := $(M2_DIR)/node_modules/.m2-deps

$(M2_DEPS): $(M2_DIR)/package.json
	npm install --prefix $(M2_DIR) --ignore-scripts --no-fund --no-audit --package-lock=true
	touch $@

v03-proofs v03-compare: v03-deps $(M1_DEPS) $(M2_DEPS)
	forge build --quiet
	node --experimental-strip-types $(M2_DIR)/run.mjs $(if $(filter v03-compare,$@),--compare)
