// FROZEN v2 snapshot for scripts/stage-bake-v21.test.mjs (section A pin).
// Generated 2026-12-06 from the stage1-grammar2 isolated tree
// (read-only source; that tree is not modified):
//   lib/gpgpuStateCacheV2.ts  sha256 4f201a55e16396f7
//   lib/gpgpuStateCache.ts    sha256 0c873b16c207a637
// The bundle is the pinned v2 reader/writer exactly as frozen; the
// test compares the in-tree v2.1 module against these bytes. Do not
// edit by hand — regenerate from the same source tree if the pin is
// ever re-based (that is a pin change, not a test fix).
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// ../home/hatch/workspace/monosphere-audit/project/node_modules/react/cjs/react.production.js
var require_react_production = __commonJS({
  "../home/hatch/workspace/monosphere-audit/project/node_modules/react/cjs/react.production.js"(exports) {
    "use strict";
    var REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element");
    var REACT_PORTAL_TYPE = Symbol.for("react.portal");
    var REACT_FRAGMENT_TYPE = Symbol.for("react.fragment");
    var REACT_STRICT_MODE_TYPE = Symbol.for("react.strict_mode");
    var REACT_PROFILER_TYPE = Symbol.for("react.profiler");
    var REACT_CONSUMER_TYPE = Symbol.for("react.consumer");
    var REACT_CONTEXT_TYPE = Symbol.for("react.context");
    var REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref");
    var REACT_SUSPENSE_TYPE = Symbol.for("react.suspense");
    var REACT_MEMO_TYPE = Symbol.for("react.memo");
    var REACT_LAZY_TYPE = Symbol.for("react.lazy");
    var REACT_ACTIVITY_TYPE = Symbol.for("react.activity");
    var REACT_VIEW_TRANSITION_TYPE = Symbol.for("react.view_transition");
    var MAYBE_ITERATOR_SYMBOL = Symbol.iterator;
    function getIteratorFn(maybeIterable) {
      if (null === maybeIterable || "object" !== typeof maybeIterable) return null;
      maybeIterable = MAYBE_ITERATOR_SYMBOL && maybeIterable[MAYBE_ITERATOR_SYMBOL] || maybeIterable["@@iterator"];
      return "function" === typeof maybeIterable ? maybeIterable : null;
    }
    var ReactNoopUpdateQueue = {
      isMounted: function() {
        return false;
      },
      enqueueForceUpdate: function() {
      },
      enqueueReplaceState: function() {
      },
      enqueueSetState: function() {
      }
    };
    var assign = Object.assign;
    var emptyObject = {};
    function Component(props, context, updater) {
      this.props = props;
      this.context = context;
      this.refs = emptyObject;
      this.updater = updater || ReactNoopUpdateQueue;
    }
    Component.prototype.isReactComponent = {};
    Component.prototype.setState = function(partialState, callback) {
      if ("object" !== typeof partialState && "function" !== typeof partialState && null != partialState)
        throw Error(
          "takes an object of state variables to update or a function which returns an object of state variables."
        );
      this.updater.enqueueSetState(this, partialState, callback, "setState");
    };
    Component.prototype.forceUpdate = function(callback) {
      this.updater.enqueueForceUpdate(this, callback, "forceUpdate");
    };
    function ComponentDummy() {
    }
    ComponentDummy.prototype = Component.prototype;
    function PureComponent(props, context, updater) {
      this.props = props;
      this.context = context;
      this.refs = emptyObject;
      this.updater = updater || ReactNoopUpdateQueue;
    }
    var pureComponentPrototype = PureComponent.prototype = new ComponentDummy();
    pureComponentPrototype.constructor = PureComponent;
    assign(pureComponentPrototype, Component.prototype);
    pureComponentPrototype.isPureReactComponent = true;
    var isArrayImpl = Array.isArray;
    function noop() {
    }
    var ReactSharedInternals = { H: null, A: null, T: null, S: null };
    var hasOwnProperty = Object.prototype.hasOwnProperty;
    function ReactElement(type, key, props) {
      var refProp = props.ref;
      return {
        $$typeof: REACT_ELEMENT_TYPE,
        type,
        key,
        ref: void 0 !== refProp ? refProp : null,
        props
      };
    }
    function cloneAndReplaceKey(oldElement, newKey) {
      return ReactElement(oldElement.type, newKey, oldElement.props);
    }
    function isValidElement(object) {
      return "object" === typeof object && null !== object && object.$$typeof === REACT_ELEMENT_TYPE;
    }
    function escape(key) {
      var escaperLookup = { "=": "=0", ":": "=2" };
      return "$" + key.replace(/[=:]/g, function(match) {
        return escaperLookup[match];
      });
    }
    var userProvidedKeyEscapeRegex = /\/+/g;
    function getElementKey(element, index) {
      return "object" === typeof element && null !== element && null != element.key ? escape("" + element.key) : index.toString(36);
    }
    function resolveThenable(thenable) {
      switch (thenable.status) {
        case "fulfilled":
          return thenable.value;
        case "rejected":
          throw thenable.reason;
        default:
          switch ("string" === typeof thenable.status ? thenable.then(noop, noop) : (thenable.status = "pending", thenable.then(
            function(fulfilledValue) {
              "pending" === thenable.status && (thenable.status = "fulfilled", thenable.value = fulfilledValue);
            },
            function(error) {
              "pending" === thenable.status && (thenable.status = "rejected", thenable.reason = error);
            }
          )), thenable.status) {
            case "fulfilled":
              return thenable.value;
            case "rejected":
              throw thenable.reason;
          }
      }
      throw thenable;
    }
    function mapIntoArray(children, array, escapedPrefix, nameSoFar, callback) {
      var type = typeof children;
      if ("undefined" === type || "boolean" === type) children = null;
      var invokeCallback = false;
      if (null === children) invokeCallback = true;
      else
        switch (type) {
          case "bigint":
          case "string":
          case "number":
            invokeCallback = true;
            break;
          case "object":
            switch (children.$$typeof) {
              case REACT_ELEMENT_TYPE:
              case REACT_PORTAL_TYPE:
                invokeCallback = true;
                break;
              case REACT_LAZY_TYPE:
                return invokeCallback = children._init, mapIntoArray(
                  invokeCallback(children._payload),
                  array,
                  escapedPrefix,
                  nameSoFar,
                  callback
                );
            }
        }
      if (invokeCallback)
        return callback = callback(children), invokeCallback = "" === nameSoFar ? "." + getElementKey(children, 0) : nameSoFar, isArrayImpl(callback) ? (escapedPrefix = "", null != invokeCallback && (escapedPrefix = invokeCallback.replace(userProvidedKeyEscapeRegex, "$&/") + "/"), mapIntoArray(callback, array, escapedPrefix, "", function(c) {
          return c;
        })) : null != callback && (isValidElement(callback) && (callback = cloneAndReplaceKey(
          callback,
          escapedPrefix + (null == callback.key || children && children.key === callback.key ? "" : ("" + callback.key).replace(
            userProvidedKeyEscapeRegex,
            "$&/"
          ) + "/") + invokeCallback
        )), array.push(callback)), 1;
      invokeCallback = 0;
      var nextNamePrefix = "" === nameSoFar ? "." : nameSoFar + ":";
      if (isArrayImpl(children))
        for (var i = 0; i < children.length; i++)
          nameSoFar = children[i], type = nextNamePrefix + getElementKey(nameSoFar, i), invokeCallback += mapIntoArray(
            nameSoFar,
            array,
            escapedPrefix,
            type,
            callback
          );
      else if (i = getIteratorFn(children), "function" === typeof i)
        for (children = i.call(children), i = 0; !(nameSoFar = children.next()).done; )
          nameSoFar = nameSoFar.value, type = nextNamePrefix + getElementKey(nameSoFar, i++), invokeCallback += mapIntoArray(
            nameSoFar,
            array,
            escapedPrefix,
            type,
            callback
          );
      else if ("object" === type) {
        if ("function" === typeof children.then)
          return mapIntoArray(
            resolveThenable(children),
            array,
            escapedPrefix,
            nameSoFar,
            callback
          );
        array = String(children);
        throw Error(
          "Objects are not valid as a React child (found: " + ("[object Object]" === array ? "object with keys {" + Object.keys(children).join(", ") + "}" : array) + "). If you meant to render a collection of children, use an array instead."
        );
      }
      return invokeCallback;
    }
    function mapChildren(children, func, context) {
      if (null == children) return children;
      var result = [], count = 0;
      mapIntoArray(children, result, "", "", function(child) {
        return func.call(context, child, count++);
      });
      return result;
    }
    function lazyInitializer(payload) {
      if (-1 === payload._status) {
        var ctor = payload._result, thenable = ctor();
        thenable.then(
          function(moduleObject) {
            if (0 === payload._status || -1 === payload._status)
              payload._status = 1, payload._result = moduleObject, void 0 === thenable.status && (thenable.status = "fulfilled", thenable.value = moduleObject);
          },
          function(error) {
            if (0 === payload._status || -1 === payload._status)
              payload._status = 2, payload._result = error, void 0 === thenable.status && (thenable.status = "rejected", thenable.reason = error);
          }
        );
        -1 === payload._status && (payload._status = 0, payload._result = thenable);
      }
      if (1 === payload._status) return payload._result.default;
      throw payload._result;
    }
    var reportGlobalError = "function" === typeof reportError ? reportError : function(error) {
      if ("object" === typeof window && "function" === typeof window.ErrorEvent) {
        var event = new window.ErrorEvent("error", {
          bubbles: true,
          cancelable: true,
          message: "object" === typeof error && null !== error && "string" === typeof error.message ? String(error.message) : String(error),
          error
        });
        if (!window.dispatchEvent(event)) return;
      } else if ("object" === typeof process && "function" === typeof process.emit) {
        process.emit("uncaughtException", error);
        return;
      }
      console.error(error);
    };
    function startTransition(scope) {
      var prevTransition = ReactSharedInternals.T, currentTransition = {};
      currentTransition.types = null !== prevTransition ? prevTransition.types : null;
      ReactSharedInternals.T = currentTransition;
      try {
        var returnValue = scope(), onStartTransitionFinish = ReactSharedInternals.S;
        null !== onStartTransitionFinish && onStartTransitionFinish(currentTransition, returnValue);
        "object" === typeof returnValue && null !== returnValue && "function" === typeof returnValue.then && returnValue.then(noop, reportGlobalError);
      } catch (error) {
        reportGlobalError(error);
      } finally {
        null !== prevTransition && null !== currentTransition.types && (prevTransition.types = currentTransition.types), ReactSharedInternals.T = prevTransition;
      }
    }
    function addTransitionType(type) {
      var transition = ReactSharedInternals.T;
      if (null !== transition) {
        var transitionTypes = transition.types;
        null === transitionTypes ? transition.types = [type] : -1 === transitionTypes.indexOf(type) && transitionTypes.push(type);
      } else startTransition(addTransitionType.bind(null, type));
    }
    var Children = {
      map: mapChildren,
      forEach: function(children, forEachFunc, forEachContext) {
        mapChildren(
          children,
          function() {
            forEachFunc.apply(this, arguments);
          },
          forEachContext
        );
      },
      count: function(children) {
        var n = 0;
        mapChildren(children, function() {
          n++;
        });
        return n;
      },
      toArray: function(children) {
        return mapChildren(children, function(child) {
          return child;
        }) || [];
      },
      only: function(children) {
        if (!isValidElement(children))
          throw Error(
            "React.Children.only expected to receive a single React element child."
          );
        return children;
      }
    };
    exports.Activity = REACT_ACTIVITY_TYPE;
    exports.Children = Children;
    exports.Component = Component;
    exports.Fragment = REACT_FRAGMENT_TYPE;
    exports.Profiler = REACT_PROFILER_TYPE;
    exports.PureComponent = PureComponent;
    exports.StrictMode = REACT_STRICT_MODE_TYPE;
    exports.Suspense = REACT_SUSPENSE_TYPE;
    exports.ViewTransition = REACT_VIEW_TRANSITION_TYPE;
    exports.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = ReactSharedInternals;
    exports.__COMPILER_RUNTIME = {
      __proto__: null,
      c: function(size) {
        return ReactSharedInternals.H.useMemoCache(size);
      }
    };
    exports.addTransitionType = addTransitionType;
    exports.cache = function(fn) {
      return function() {
        return fn.apply(null, arguments);
      };
    };
    exports.cacheSignal = function() {
      return null;
    };
    exports.cloneElement = function(element, config, children) {
      if (null === element || void 0 === element)
        throw Error(
          "The argument must be a React element, but you passed " + element + "."
        );
      var props = assign({}, element.props), key = element.key;
      if (null != config)
        for (propName in void 0 !== config.key && (key = "" + config.key), config)
          !hasOwnProperty.call(config, propName) || "key" === propName || "__self" === propName || "__source" === propName || "ref" === propName && void 0 === config.ref || (props[propName] = config[propName]);
      var propName = arguments.length - 2;
      if (1 === propName) props.children = children;
      else if (1 < propName) {
        for (var childArray = Array(propName), i = 0; i < propName; i++)
          childArray[i] = arguments[i + 2];
        props.children = childArray;
      }
      return ReactElement(element.type, key, props);
    };
    exports.createContext = function(defaultValue) {
      defaultValue = {
        $$typeof: REACT_CONTEXT_TYPE,
        _currentValue: defaultValue,
        _currentValue2: defaultValue,
        _threadCount: 0,
        Provider: null,
        Consumer: null
      };
      defaultValue.Provider = defaultValue;
      defaultValue.Consumer = {
        $$typeof: REACT_CONSUMER_TYPE,
        _context: defaultValue
      };
      return defaultValue;
    };
    exports.createElement = function(type, config, children) {
      var propName, props = {}, key = null;
      if (null != config)
        for (propName in void 0 !== config.key && (key = "" + config.key), config)
          hasOwnProperty.call(config, propName) && "key" !== propName && "__self" !== propName && "__source" !== propName && (props[propName] = config[propName]);
      var childrenLength = arguments.length - 2;
      if (1 === childrenLength) props.children = children;
      else if (1 < childrenLength) {
        for (var childArray = Array(childrenLength), i = 0; i < childrenLength; i++)
          childArray[i] = arguments[i + 2];
        props.children = childArray;
      }
      if (type && type.defaultProps)
        for (propName in childrenLength = type.defaultProps, childrenLength)
          void 0 === props[propName] && (props[propName] = childrenLength[propName]);
      return ReactElement(type, key, props);
    };
    exports.createRef = function() {
      return { current: null };
    };
    exports.forwardRef = function(render) {
      return { $$typeof: REACT_FORWARD_REF_TYPE, render };
    };
    exports.isValidElement = isValidElement;
    exports.lazy = function(ctor) {
      return {
        $$typeof: REACT_LAZY_TYPE,
        _payload: { _status: -1, _result: ctor },
        _init: lazyInitializer
      };
    };
    exports.memo = function(type, compare) {
      return {
        $$typeof: REACT_MEMO_TYPE,
        type,
        compare: void 0 === compare ? null : compare
      };
    };
    exports.startTransition = startTransition;
    exports.unstable_useCacheRefresh = function() {
      return ReactSharedInternals.H.useCacheRefresh();
    };
    exports.use = function(usable) {
      return ReactSharedInternals.H.use(usable);
    };
    exports.useActionState = function(action, initialState, permalink) {
      return ReactSharedInternals.H.useActionState(action, initialState, permalink);
    };
    exports.useCallback = function(callback, deps) {
      return ReactSharedInternals.H.useCallback(callback, deps);
    };
    exports.useContext = function(Context) {
      return ReactSharedInternals.H.useContext(Context);
    };
    exports.useDebugValue = function() {
    };
    exports.useDeferredValue = function(value, initialValue) {
      return ReactSharedInternals.H.useDeferredValue(value, initialValue);
    };
    exports.useEffect = function(create, deps) {
      return ReactSharedInternals.H.useEffect(create, deps);
    };
    exports.useEffectEvent = function(callback) {
      return ReactSharedInternals.H.useEffectEvent(callback);
    };
    exports.useId = function() {
      return ReactSharedInternals.H.useId();
    };
    exports.useImperativeHandle = function(ref, create, deps) {
      return ReactSharedInternals.H.useImperativeHandle(ref, create, deps);
    };
    exports.useInsertionEffect = function(create, deps) {
      return ReactSharedInternals.H.useInsertionEffect(create, deps);
    };
    exports.useLayoutEffect = function(create, deps) {
      return ReactSharedInternals.H.useLayoutEffect(create, deps);
    };
    exports.useMemo = function(create, deps) {
      return ReactSharedInternals.H.useMemo(create, deps);
    };
    exports.useOptimistic = function(passthrough, reducer) {
      return ReactSharedInternals.H.useOptimistic(passthrough, reducer);
    };
    exports.useReducer = function(reducer, initialArg, init) {
      return ReactSharedInternals.H.useReducer(reducer, initialArg, init);
    };
    exports.useRef = function(initialValue) {
      return ReactSharedInternals.H.useRef(initialValue);
    };
    exports.useState = function(initialState) {
      return ReactSharedInternals.H.useState(initialState);
    };
    exports.useSyncExternalStore = function(subscribe, getSnapshot, getServerSnapshot) {
      return ReactSharedInternals.H.useSyncExternalStore(
        subscribe,
        getSnapshot,
        getServerSnapshot
      );
    };
    exports.useTransition = function() {
      return ReactSharedInternals.H.useTransition();
    };
    exports.version = "19.3.1";
  }
});

// ../home/hatch/workspace/monosphere-audit/project/node_modules/react/cjs/react.development.js
var require_react_development = __commonJS({
  "../home/hatch/workspace/monosphere-audit/project/node_modules/react/cjs/react.development.js"(exports, module) {
    "use strict";
    "production" !== process.env.NODE_ENV && (function() {
      function defineDeprecationWarning(methodName, info) {
        Object.defineProperty(Component.prototype, methodName, {
          get: function() {
            console.warn(
              "%s(...) is deprecated in plain JavaScript React classes. %s",
              info[0],
              info[1]
            );
          }
        });
      }
      function getIteratorFn(maybeIterable) {
        if (null === maybeIterable || "object" !== typeof maybeIterable)
          return null;
        maybeIterable = MAYBE_ITERATOR_SYMBOL && maybeIterable[MAYBE_ITERATOR_SYMBOL] || maybeIterable["@@iterator"];
        return "function" === typeof maybeIterable ? maybeIterable : null;
      }
      function warnNoop(publicInstance, callerName) {
        publicInstance = (publicInstance = publicInstance.constructor) && (publicInstance.displayName || publicInstance.name) || "ReactClass";
        var warningKey = publicInstance + "." + callerName;
        didWarnStateUpdateForUnmountedComponent[warningKey] || (console.error(
          "Can't call %s on a component that is not yet mounted. This is a no-op, but it might indicate a bug in your application. Instead, assign to `this.state` directly or define a `state = {};` class property with the desired state in the %s component.",
          callerName,
          publicInstance
        ), didWarnStateUpdateForUnmountedComponent[warningKey] = true);
      }
      function Component(props, context, updater) {
        this.props = props;
        this.context = context;
        this.refs = emptyObject;
        this.updater = updater || ReactNoopUpdateQueue;
      }
      function ComponentDummy() {
      }
      function PureComponent(props, context, updater) {
        this.props = props;
        this.context = context;
        this.refs = emptyObject;
        this.updater = updater || ReactNoopUpdateQueue;
      }
      function noop() {
      }
      function testStringCoercion(value) {
        return "" + value;
      }
      function checkKeyStringCoercion(value) {
        try {
          testStringCoercion(value);
          var JSCompiler_inline_result = false;
        } catch (e) {
          JSCompiler_inline_result = true;
        }
        if (JSCompiler_inline_result) {
          JSCompiler_inline_result = console;
          var JSCompiler_temp_const = JSCompiler_inline_result.error;
          var JSCompiler_inline_result$jscomp$0 = "function" === typeof Symbol && Symbol.toStringTag && value[Symbol.toStringTag] || value.constructor.name || "Object";
          JSCompiler_temp_const.call(
            JSCompiler_inline_result,
            "The provided key is an unsupported type %s. This value must be coerced to a string before using it here.",
            JSCompiler_inline_result$jscomp$0
          );
          return testStringCoercion(value);
        }
      }
      function getComponentNameFromType(type) {
        if (null == type) return null;
        if ("function" === typeof type)
          return type.$$typeof === REACT_CLIENT_REFERENCE ? null : type.displayName || type.name || null;
        if ("string" === typeof type) return type;
        switch (type) {
          case REACT_FRAGMENT_TYPE:
            return "Fragment";
          case REACT_PROFILER_TYPE:
            return "Profiler";
          case REACT_STRICT_MODE_TYPE:
            return "StrictMode";
          case REACT_SUSPENSE_TYPE:
            return "Suspense";
          case REACT_SUSPENSE_LIST_TYPE:
            return "SuspenseList";
          case REACT_ACTIVITY_TYPE:
            return "Activity";
          case REACT_VIEW_TRANSITION_TYPE:
            return "ViewTransition";
        }
        if ("object" === typeof type)
          switch ("number" === typeof type.tag && console.error(
            "Received an unexpected object in getComponentNameFromType(). This is likely a bug in React. Please file an issue."
          ), type.$$typeof) {
            case REACT_PORTAL_TYPE:
              return "Portal";
            case REACT_CONTEXT_TYPE:
              return type.displayName || "Context";
            case REACT_CONSUMER_TYPE:
              return (type._context.displayName || "Context") + ".Consumer";
            case REACT_FORWARD_REF_TYPE:
              var innerType = type.render;
              type = type.displayName;
              type || (type = innerType.displayName || innerType.name || "", type = "" !== type ? "ForwardRef(" + type + ")" : "ForwardRef");
              return type;
            case REACT_MEMO_TYPE:
              return innerType = type.displayName || null, null !== innerType ? innerType : getComponentNameFromType(type.type) || "Memo";
            case REACT_LAZY_TYPE:
              innerType = type._payload;
              type = type._init;
              try {
                return getComponentNameFromType(type(innerType));
              } catch (x) {
              }
          }
        return null;
      }
      function getTaskName(type) {
        if (type === REACT_FRAGMENT_TYPE) return "<>";
        if ("object" === typeof type && null !== type && type.$$typeof === REACT_LAZY_TYPE)
          return "<...>";
        try {
          var name = getComponentNameFromType(type);
          return name ? "<" + name + ">" : "<...>";
        } catch (x) {
          return "<...>";
        }
      }
      function getOwner() {
        var dispatcher = ReactSharedInternals.A;
        return null === dispatcher ? null : dispatcher.getOwner();
      }
      function UnknownOwner() {
        return Error("react-stack-top-frame");
      }
      function hasValidKey(config) {
        if (hasOwnProperty.call(config, "key")) {
          var getter = Object.getOwnPropertyDescriptor(config, "key").get;
          if (getter && getter.isReactWarning) return false;
        }
        return void 0 !== config.key;
      }
      function defineKeyPropWarningGetter(props, displayName) {
        function warnAboutAccessingKey() {
          specialPropKeyWarningShown || (specialPropKeyWarningShown = true, console.error(
            "%s: `key` is not a prop. Trying to access it will result in `undefined` being returned. If you need to access the same value within the child component, you should pass it as a different prop. (https://react.dev/link/special-props)",
            displayName
          ));
        }
        warnAboutAccessingKey.isReactWarning = true;
        Object.defineProperty(props, "key", {
          get: warnAboutAccessingKey,
          configurable: true
        });
      }
      function elementRefGetterWithDeprecationWarning() {
        var componentName = getComponentNameFromType(this.type);
        didWarnAboutElementRef[componentName] || (didWarnAboutElementRef[componentName] = true, console.error(
          "Accessing element.ref was removed in React 19. ref is now a regular prop. It will be removed from the JSX Element type in a future release."
        ));
        componentName = this.props.ref;
        return void 0 !== componentName ? componentName : null;
      }
      function ReactElement(type, key, props, owner, debugStack, debugTask) {
        var refProp = props.ref;
        type = {
          $$typeof: REACT_ELEMENT_TYPE,
          type,
          key,
          props,
          _owner: owner
        };
        null !== (void 0 !== refProp ? refProp : null) ? Object.defineProperty(type, "ref", {
          enumerable: false,
          get: elementRefGetterWithDeprecationWarning
        }) : Object.defineProperty(type, "ref", { enumerable: false, value: null });
        type._store = {};
        Object.defineProperty(type._store, "validated", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: 0
        });
        Object.defineProperty(type, "_debugInfo", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: null
        });
        Object.defineProperty(type, "_debugStack", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: debugStack
        });
        Object.defineProperty(type, "_debugTask", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: debugTask
        });
        Object.freeze && (Object.freeze(type.props), Object.freeze(type));
        return type;
      }
      function cloneAndReplaceKey(oldElement, newKey) {
        newKey = ReactElement(
          oldElement.type,
          newKey,
          oldElement.props,
          oldElement._owner,
          oldElement._debugStack,
          oldElement._debugTask
        );
        oldElement._store && (newKey._store.validated = oldElement._store.validated);
        return newKey;
      }
      function validateChildKeys(node) {
        isValidElement(node) ? node._store && (node._store.validated = 1) : "object" === typeof node && null !== node && node.$$typeof === REACT_LAZY_TYPE && ("fulfilled" === node._payload.status ? isValidElement(node._payload.value) && node._payload.value._store && (node._payload.value._store.validated = 1) : node._store && (node._store.validated = 1));
      }
      function isValidElement(object) {
        return "object" === typeof object && null !== object && object.$$typeof === REACT_ELEMENT_TYPE;
      }
      function escape(key) {
        var escaperLookup = { "=": "=0", ":": "=2" };
        return "$" + key.replace(/[=:]/g, function(match) {
          return escaperLookup[match];
        });
      }
      function getElementKey(element, index) {
        return "object" === typeof element && null !== element && null != element.key ? (checkKeyStringCoercion(element.key), escape("" + element.key)) : index.toString(36);
      }
      function resolveThenable(thenable) {
        switch (thenable.status) {
          case "fulfilled":
            return thenable.value;
          case "rejected":
            throw thenable.reason;
          default:
            switch ("string" === typeof thenable.status ? thenable.then(noop, noop) : (thenable.status = "pending", thenable.then(
              function(fulfilledValue) {
                "pending" === thenable.status && (thenable.status = "fulfilled", thenable.value = fulfilledValue);
              },
              function(error) {
                "pending" === thenable.status && (thenable.status = "rejected", thenable.reason = error);
              }
            )), thenable.status) {
              case "fulfilled":
                return thenable.value;
              case "rejected":
                throw thenable.reason;
            }
        }
        throw thenable;
      }
      function mapIntoArray(children, array, escapedPrefix, nameSoFar, callback) {
        var type = typeof children;
        if ("undefined" === type || "boolean" === type) children = null;
        var invokeCallback = false;
        if (null === children) invokeCallback = true;
        else
          switch (type) {
            case "bigint":
            case "string":
            case "number":
              invokeCallback = true;
              break;
            case "object":
              switch (children.$$typeof) {
                case REACT_ELEMENT_TYPE:
                case REACT_PORTAL_TYPE:
                  invokeCallback = true;
                  break;
                case REACT_LAZY_TYPE:
                  return invokeCallback = children._init, mapIntoArray(
                    invokeCallback(children._payload),
                    array,
                    escapedPrefix,
                    nameSoFar,
                    callback
                  );
              }
          }
        if (invokeCallback) {
          invokeCallback = children;
          callback = callback(invokeCallback);
          var childKey = "" === nameSoFar ? "." + getElementKey(invokeCallback, 0) : nameSoFar;
          isArrayImpl(callback) ? (escapedPrefix = "", null != childKey && (escapedPrefix = childKey.replace(userProvidedKeyEscapeRegex, "$&/") + "/"), mapIntoArray(callback, array, escapedPrefix, "", function(c) {
            return c;
          })) : null != callback && (isValidElement(callback) && (null != callback.key && (invokeCallback && invokeCallback.key === callback.key || checkKeyStringCoercion(callback.key)), escapedPrefix = cloneAndReplaceKey(
            callback,
            escapedPrefix + (null == callback.key || invokeCallback && invokeCallback.key === callback.key ? "" : ("" + callback.key).replace(
              userProvidedKeyEscapeRegex,
              "$&/"
            ) + "/") + childKey
          ), "" !== nameSoFar && null != invokeCallback && isValidElement(invokeCallback) && null == invokeCallback.key && invokeCallback._store && !invokeCallback._store.validated && (escapedPrefix._store.validated = 2), callback = escapedPrefix), array.push(callback));
          return 1;
        }
        invokeCallback = 0;
        childKey = "" === nameSoFar ? "." : nameSoFar + ":";
        if (isArrayImpl(children))
          for (var i = 0; i < children.length; i++)
            nameSoFar = children[i], type = childKey + getElementKey(nameSoFar, i), invokeCallback += mapIntoArray(
              nameSoFar,
              array,
              escapedPrefix,
              type,
              callback
            );
        else if (i = getIteratorFn(children), "function" === typeof i)
          for (i === children.entries && (didWarnAboutMaps || console.warn(
            "Using Maps as children is not supported. Use an array of keyed ReactElements instead."
          ), didWarnAboutMaps = true), children = i.call(children), i = 0; !(nameSoFar = children.next()).done; )
            nameSoFar = nameSoFar.value, type = childKey + getElementKey(nameSoFar, i++), invokeCallback += mapIntoArray(
              nameSoFar,
              array,
              escapedPrefix,
              type,
              callback
            );
        else if ("object" === type) {
          if ("function" === typeof children.then)
            return mapIntoArray(
              resolveThenable(children),
              array,
              escapedPrefix,
              nameSoFar,
              callback
            );
          array = String(children);
          throw Error(
            "Objects are not valid as a React child (found: " + ("[object Object]" === array ? "object with keys {" + Object.keys(children).join(", ") + "}" : array) + "). If you meant to render a collection of children, use an array instead."
          );
        }
        return invokeCallback;
      }
      function mapChildren(children, func, context) {
        if (null == children) return children;
        var result = [], count = 0;
        mapIntoArray(children, result, "", "", function(child) {
          return func.call(context, child, count++);
        });
        return result;
      }
      function lazyInitializer(payload) {
        if (-1 === payload._status) {
          var resolveDebugValue = null, rejectDebugValue = null, ioInfo = payload._ioInfo;
          null != ioInfo && (ioInfo.start = ioInfo.end = performance.now(), ioInfo.value = new Promise(function(resolve, reject) {
            resolveDebugValue = resolve;
            rejectDebugValue = reject;
          }));
          ioInfo = payload._result;
          var thenable = ioInfo();
          thenable.then(
            function(moduleObject) {
              if (0 === payload._status || -1 === payload._status) {
                payload._status = 1;
                payload._result = moduleObject;
                var _ioInfo = payload._ioInfo;
                if (null != _ioInfo) {
                  _ioInfo.end = performance.now();
                  var debugValue = null == moduleObject ? void 0 : moduleObject.default;
                  resolveDebugValue(debugValue);
                  _ioInfo.value.status = "fulfilled";
                  _ioInfo.value.value = debugValue;
                }
                void 0 === thenable.status && (thenable.status = "fulfilled", thenable.value = moduleObject);
              }
            },
            function(error) {
              if (0 === payload._status || -1 === payload._status) {
                payload._status = 2;
                payload._result = error;
                var _ioInfo2 = payload._ioInfo;
                null != _ioInfo2 && (_ioInfo2.end = performance.now(), _ioInfo2.value.then(noop, noop), rejectDebugValue(error), _ioInfo2.value.status = "rejected", _ioInfo2.value.reason = error);
                void 0 === thenable.status && (thenable.status = "rejected", thenable.reason = error);
              }
            }
          );
          ioInfo = payload._ioInfo;
          if (null != ioInfo) {
            var displayName = thenable.displayName;
            "string" === typeof displayName && (ioInfo.name = displayName);
          }
          -1 === payload._status && (payload._status = 0, payload._result = thenable);
        }
        if (1 === payload._status)
          return ioInfo = payload._result, void 0 === ioInfo && console.error(
            "lazy: Expected the result of a dynamic import() call. Instead received: %s\n\nYour code should look like: \n  const MyComponent = lazy(() => import('./MyComponent'))\n\nDid you accidentally put curly braces around the import?",
            ioInfo
          ), "default" in ioInfo || console.error(
            "lazy: Expected the result of a dynamic import() call. Instead received: %s\n\nYour code should look like: \n  const MyComponent = lazy(() => import('./MyComponent'))",
            ioInfo
          ), ioInfo.default;
        throw payload._result;
      }
      function resolveDispatcher() {
        var dispatcher = ReactSharedInternals.H;
        null === dispatcher && console.error(
          "Invalid hook call. Hooks can only be called inside of the body of a function component. This could happen for one of the following reasons:\n1. You might have mismatching versions of React and the renderer (such as React DOM)\n2. You might be breaking the Rules of Hooks\n3. You might have more than one copy of React in the same app\nSee https://react.dev/link/invalid-hook-call for tips about how to debug and fix this problem."
        );
        return dispatcher;
      }
      function releaseAsyncTransition() {
        ReactSharedInternals.asyncTransitions--;
      }
      function startTransition(scope) {
        var prevTransition = ReactSharedInternals.T, currentTransition = {};
        currentTransition.types = null !== prevTransition ? prevTransition.types : null;
        currentTransition._updatedFibers = /* @__PURE__ */ new Set();
        ReactSharedInternals.T = currentTransition;
        try {
          var returnValue = scope(), onStartTransitionFinish = ReactSharedInternals.S;
          null !== onStartTransitionFinish && onStartTransitionFinish(currentTransition, returnValue);
          "object" === typeof returnValue && null !== returnValue && "function" === typeof returnValue.then && (ReactSharedInternals.asyncTransitions++, returnValue.then(releaseAsyncTransition, releaseAsyncTransition), returnValue.then(noop, reportGlobalError));
        } catch (error) {
          reportGlobalError(error);
        } finally {
          null === prevTransition && currentTransition._updatedFibers && (scope = currentTransition._updatedFibers.size, currentTransition._updatedFibers.clear(), 10 < scope && console.warn(
            "Detected a large number of updates inside startTransition. If this is due to a subscription please re-write it to use React provided hooks. Otherwise concurrent mode guarantees are off the table."
          )), null !== prevTransition && null !== currentTransition.types && (null !== prevTransition.types && prevTransition.types !== currentTransition.types && console.error(
            "We expected inner Transitions to have transferred the outer types set and that you cannot add to the outer Transition while inside the inner.This is a bug in React."
          ), prevTransition.types = currentTransition.types), ReactSharedInternals.T = prevTransition;
        }
      }
      function addTransitionType(type) {
        var transition = ReactSharedInternals.T;
        if (null !== transition) {
          var transitionTypes = transition.types;
          null === transitionTypes ? transition.types = [type] : -1 === transitionTypes.indexOf(type) && transitionTypes.push(type);
        } else
          0 === ReactSharedInternals.asyncTransitions && console.error(
            "addTransitionType can only be called inside a `startTransition()` callback. It must be associated with a specific Transition."
          ), startTransition(addTransitionType.bind(null, type));
      }
      function enqueueTask(task) {
        if (null === enqueueTaskImpl)
          try {
            var requireString = ("require" + Math.random()).slice(0, 7);
            enqueueTaskImpl = (module && module[requireString]).call(
              module,
              "timers"
            ).setImmediate;
          } catch (_err) {
            enqueueTaskImpl = function(callback) {
              false === didWarnAboutMessageChannel && (didWarnAboutMessageChannel = true, "undefined" === typeof MessageChannel && console.error(
                "This browser does not have a MessageChannel implementation, so enqueuing tasks via await act(async () => ...) will fail. Please file an issue at https://github.com/facebook/react/issues if you encounter this warning."
              ));
              var channel = new MessageChannel();
              channel.port1.onmessage = callback;
              channel.port2.postMessage(void 0);
            };
          }
        return enqueueTaskImpl(task);
      }
      function aggregateErrors(errors) {
        return 1 < errors.length && "function" === typeof AggregateError ? new AggregateError(errors) : errors[0];
      }
      function popActScope(prevActQueue, prevActScopeDepth) {
        prevActScopeDepth !== actScopeDepth - 1 && console.error(
          "You seem to have overlapping act() calls, this is not supported. Be sure to await previous act() calls before making a new one. "
        );
        actScopeDepth = prevActScopeDepth;
      }
      function recursivelyFlushAsyncActWork(returnValue, resolve, reject) {
        var queue = ReactSharedInternals.actQueue;
        if (null !== queue)
          if (0 !== queue.length)
            try {
              flushActQueue(queue);
              enqueueTask(function() {
                return recursivelyFlushAsyncActWork(returnValue, resolve, reject);
              });
              return;
            } catch (error) {
              ReactSharedInternals.thrownErrors.push(error);
            }
          else ReactSharedInternals.actQueue = null;
        0 < ReactSharedInternals.thrownErrors.length ? (queue = aggregateErrors(ReactSharedInternals.thrownErrors), ReactSharedInternals.thrownErrors.length = 0, reject(queue)) : resolve(returnValue);
      }
      function flushActQueue(queue) {
        if (!isFlushing) {
          isFlushing = true;
          var i = 0;
          try {
            for (; i < queue.length; i++) {
              var callback = queue[i];
              do {
                ReactSharedInternals.didUsePromise = false;
                var continuation = callback(false);
                if (null !== continuation) {
                  if (ReactSharedInternals.didUsePromise) {
                    queue[i] = callback;
                    queue.splice(0, i);
                    return;
                  }
                  callback = continuation;
                } else break;
              } while (1);
            }
            queue.length = 0;
          } catch (error) {
            queue.splice(0, i + 1), ReactSharedInternals.thrownErrors.push(error);
          } finally {
            isFlushing = false;
          }
        }
      }
      "undefined" !== typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ && "function" === typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStart && __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStart(Error());
      var REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element"), REACT_PORTAL_TYPE = Symbol.for("react.portal"), REACT_FRAGMENT_TYPE = Symbol.for("react.fragment"), REACT_STRICT_MODE_TYPE = Symbol.for("react.strict_mode"), REACT_PROFILER_TYPE = Symbol.for("react.profiler"), REACT_CONSUMER_TYPE = Symbol.for("react.consumer"), REACT_CONTEXT_TYPE = Symbol.for("react.context"), REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref"), REACT_SUSPENSE_TYPE = Symbol.for("react.suspense"), REACT_SUSPENSE_LIST_TYPE = Symbol.for("react.suspense_list"), REACT_MEMO_TYPE = Symbol.for("react.memo"), REACT_LAZY_TYPE = Symbol.for("react.lazy"), REACT_ACTIVITY_TYPE = Symbol.for("react.activity"), REACT_VIEW_TRANSITION_TYPE = Symbol.for("react.view_transition"), MAYBE_ITERATOR_SYMBOL = Symbol.iterator, didWarnStateUpdateForUnmountedComponent = {}, ReactNoopUpdateQueue = {
        isMounted: function() {
          return false;
        },
        enqueueForceUpdate: function(publicInstance) {
          warnNoop(publicInstance, "forceUpdate");
        },
        enqueueReplaceState: function(publicInstance) {
          warnNoop(publicInstance, "replaceState");
        },
        enqueueSetState: function(publicInstance) {
          warnNoop(publicInstance, "setState");
        }
      }, assign = Object.assign, emptyObject = {};
      Object.freeze(emptyObject);
      Component.prototype.isReactComponent = {};
      Component.prototype.setState = function(partialState, callback) {
        if ("object" !== typeof partialState && "function" !== typeof partialState && null != partialState)
          throw Error(
            "takes an object of state variables to update or a function which returns an object of state variables."
          );
        this.updater.enqueueSetState(this, partialState, callback, "setState");
      };
      Component.prototype.forceUpdate = function(callback) {
        this.updater.enqueueForceUpdate(this, callback, "forceUpdate");
      };
      var deprecatedAPIs = {
        isMounted: [
          "isMounted",
          "Instead, make sure to clean up subscriptions and pending requests in componentWillUnmount to prevent memory leaks."
        ],
        replaceState: [
          "replaceState",
          "Refactor your code to use setState instead (see https://github.com/facebook/react/issues/3236)."
        ]
      };
      for (fnName in deprecatedAPIs)
        deprecatedAPIs.hasOwnProperty(fnName) && defineDeprecationWarning(fnName, deprecatedAPIs[fnName]);
      ComponentDummy.prototype = Component.prototype;
      deprecatedAPIs = PureComponent.prototype = new ComponentDummy();
      deprecatedAPIs.constructor = PureComponent;
      assign(deprecatedAPIs, Component.prototype);
      deprecatedAPIs.isPureReactComponent = true;
      var isArrayImpl = Array.isArray, REACT_CLIENT_REFERENCE = Symbol.for("react.client.reference"), ReactSharedInternals = {
        H: null,
        A: null,
        T: null,
        S: null,
        actQueue: null,
        asyncTransitions: 0,
        isBatchingLegacy: false,
        didScheduleLegacyUpdate: false,
        didUsePromise: false,
        thrownErrors: [],
        getCurrentStack: null,
        recentlyCreatedOwnerStacks: 0
      }, hasOwnProperty = Object.prototype.hasOwnProperty, createTask = console.createTask ? console.createTask : function() {
        return null;
      };
      deprecatedAPIs = {
        react_stack_bottom_frame: function(callStackForError) {
          return callStackForError();
        }
      };
      var specialPropKeyWarningShown, didWarnAboutOldJSXRuntime;
      var didWarnAboutElementRef = {};
      var unknownOwnerDebugStack = deprecatedAPIs.react_stack_bottom_frame.bind(
        deprecatedAPIs,
        UnknownOwner
      )();
      var unknownOwnerDebugTask = createTask(getTaskName(UnknownOwner));
      var didWarnAboutMaps = false, userProvidedKeyEscapeRegex = /\/+/g, reportGlobalError = "function" === typeof reportError ? reportError : function(error) {
        if ("object" === typeof window && "function" === typeof window.ErrorEvent) {
          var event = new window.ErrorEvent("error", {
            bubbles: true,
            cancelable: true,
            message: "object" === typeof error && null !== error && "string" === typeof error.message ? String(error.message) : String(error),
            error
          });
          if (!window.dispatchEvent(event)) return;
        } else if ("object" === typeof process && "function" === typeof process.emit) {
          process.emit("uncaughtException", error);
          return;
        }
        console.error(error);
      }, didWarnAboutMessageChannel = false, enqueueTaskImpl = null, actScopeDepth = 0, didWarnNoAwaitAct = false, isFlushing = false, queueSeveralMicrotasks = "function" === typeof queueMicrotask ? function(callback) {
        queueMicrotask(function() {
          return queueMicrotask(callback);
        });
      } : enqueueTask;
      deprecatedAPIs = Object.freeze({
        __proto__: null,
        c: function(size) {
          return resolveDispatcher().useMemoCache(size);
        }
      });
      var fnName = {
        map: mapChildren,
        forEach: function(children, forEachFunc, forEachContext) {
          mapChildren(
            children,
            function() {
              forEachFunc.apply(this, arguments);
            },
            forEachContext
          );
        },
        count: function(children) {
          var n = 0;
          mapChildren(children, function() {
            n++;
          });
          return n;
        },
        toArray: function(children) {
          return mapChildren(children, function(child) {
            return child;
          }) || [];
        },
        only: function(children) {
          if (!isValidElement(children))
            throw Error(
              "React.Children.only expected to receive a single React element child."
            );
          return children;
        }
      };
      exports.Activity = REACT_ACTIVITY_TYPE;
      exports.Children = fnName;
      exports.Component = Component;
      exports.Fragment = REACT_FRAGMENT_TYPE;
      exports.Profiler = REACT_PROFILER_TYPE;
      exports.PureComponent = PureComponent;
      exports.StrictMode = REACT_STRICT_MODE_TYPE;
      exports.Suspense = REACT_SUSPENSE_TYPE;
      exports.ViewTransition = REACT_VIEW_TRANSITION_TYPE;
      exports.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = ReactSharedInternals;
      exports.__COMPILER_RUNTIME = deprecatedAPIs;
      exports.act = function(callback) {
        var prevActQueue = ReactSharedInternals.actQueue, prevActScopeDepth = actScopeDepth;
        actScopeDepth++;
        var queue = ReactSharedInternals.actQueue = null !== prevActQueue ? prevActQueue : [], didAwaitActCall = false;
        try {
          var result = callback();
        } catch (error) {
          ReactSharedInternals.thrownErrors.push(error);
        }
        if (0 < ReactSharedInternals.thrownErrors.length)
          throw popActScope(prevActQueue, prevActScopeDepth), callback = aggregateErrors(ReactSharedInternals.thrownErrors), ReactSharedInternals.thrownErrors.length = 0, callback;
        if (null !== result && "object" === typeof result && "function" === typeof result.then) {
          var thenable = result;
          queueSeveralMicrotasks(function() {
            didAwaitActCall || didWarnNoAwaitAct || (didWarnNoAwaitAct = true, console.error(
              "You called act(async () => ...) without await. This could lead to unexpected testing behaviour, interleaving multiple act calls and mixing their scopes. You should - await act(async () => ...);"
            ));
          });
          return {
            then: function(resolve, reject) {
              didAwaitActCall = true;
              thenable.then(
                function(returnValue) {
                  popActScope(prevActQueue, prevActScopeDepth);
                  if (0 === prevActScopeDepth) {
                    try {
                      flushActQueue(queue), enqueueTask(function() {
                        return recursivelyFlushAsyncActWork(
                          returnValue,
                          resolve,
                          reject
                        );
                      });
                    } catch (error$0) {
                      ReactSharedInternals.thrownErrors.push(error$0);
                    }
                    if (0 < ReactSharedInternals.thrownErrors.length) {
                      var _thrownError = aggregateErrors(
                        ReactSharedInternals.thrownErrors
                      );
                      ReactSharedInternals.thrownErrors.length = 0;
                      reject(_thrownError);
                    }
                  } else resolve(returnValue);
                },
                function(error) {
                  popActScope(prevActQueue, prevActScopeDepth);
                  0 < ReactSharedInternals.thrownErrors.length ? (error = aggregateErrors(
                    ReactSharedInternals.thrownErrors
                  ), ReactSharedInternals.thrownErrors.length = 0, reject(error)) : reject(error);
                }
              );
            }
          };
        }
        var returnValue$jscomp$0 = result;
        popActScope(prevActQueue, prevActScopeDepth);
        0 === prevActScopeDepth && (flushActQueue(queue), 0 !== queue.length && queueSeveralMicrotasks(function() {
          didAwaitActCall || didWarnNoAwaitAct || (didWarnNoAwaitAct = true, console.error(
            "A component suspended inside an `act` scope, but the `act` call was not awaited. When testing React components that depend on asynchronous data, you must await the result:\n\nawait act(() => ...)"
          ));
        }), ReactSharedInternals.actQueue = null);
        if (0 < ReactSharedInternals.thrownErrors.length)
          throw callback = aggregateErrors(ReactSharedInternals.thrownErrors), ReactSharedInternals.thrownErrors.length = 0, callback;
        return {
          then: function(resolve, reject) {
            didAwaitActCall = true;
            0 === prevActScopeDepth ? (ReactSharedInternals.actQueue = queue, enqueueTask(function() {
              return recursivelyFlushAsyncActWork(
                returnValue$jscomp$0,
                resolve,
                reject
              );
            })) : resolve(returnValue$jscomp$0);
          }
        };
      };
      exports.addTransitionType = addTransitionType;
      exports.cache = function(fn) {
        return function() {
          return fn.apply(null, arguments);
        };
      };
      exports.cacheSignal = function() {
        return null;
      };
      exports.captureOwnerStack = function() {
        var getCurrentStack = ReactSharedInternals.getCurrentStack;
        return null === getCurrentStack ? null : getCurrentStack();
      };
      exports.cloneElement = function(element, config, children) {
        if (null === element || void 0 === element)
          throw Error(
            "The argument must be a React element, but you passed " + element + "."
          );
        var props = assign({}, element.props), key = element.key, owner = element._owner;
        if (null != config) {
          var JSCompiler_inline_result;
          a: {
            if (hasOwnProperty.call(config, "ref") && (JSCompiler_inline_result = Object.getOwnPropertyDescriptor(
              config,
              "ref"
            ).get) && JSCompiler_inline_result.isReactWarning) {
              JSCompiler_inline_result = false;
              break a;
            }
            JSCompiler_inline_result = void 0 !== config.ref;
          }
          JSCompiler_inline_result && (owner = getOwner());
          hasValidKey(config) && (checkKeyStringCoercion(config.key), key = "" + config.key);
          for (propName in config)
            !hasOwnProperty.call(config, propName) || "key" === propName || "__self" === propName || "__source" === propName || "ref" === propName && void 0 === config.ref || (props[propName] = config[propName]);
        }
        var propName = arguments.length - 2;
        if (1 === propName) props.children = children;
        else if (1 < propName) {
          JSCompiler_inline_result = Array(propName);
          for (var i = 0; i < propName; i++)
            JSCompiler_inline_result[i] = arguments[i + 2];
          props.children = JSCompiler_inline_result;
        }
        props = ReactElement(
          element.type,
          key,
          props,
          owner,
          element._debugStack,
          element._debugTask
        );
        for (key = 2; key < arguments.length; key++)
          validateChildKeys(arguments[key]);
        return props;
      };
      exports.createContext = function(defaultValue) {
        defaultValue = {
          $$typeof: REACT_CONTEXT_TYPE,
          _currentValue: defaultValue,
          _currentValue2: defaultValue,
          _threadCount: 0,
          Provider: null,
          Consumer: null
        };
        defaultValue.Provider = defaultValue;
        defaultValue.Consumer = {
          $$typeof: REACT_CONSUMER_TYPE,
          _context: defaultValue
        };
        defaultValue._currentRenderer = null;
        defaultValue._currentRenderer2 = null;
        return defaultValue;
      };
      exports.createElement = function(type, config, children) {
        for (var i = 2; i < arguments.length; i++)
          validateChildKeys(arguments[i]);
        var propName;
        i = {};
        var key = null;
        if (null != config)
          for (propName in didWarnAboutOldJSXRuntime || !("__self" in config) || "key" in config || (didWarnAboutOldJSXRuntime = true, console.warn(
            "Your app (or one of its dependencies) is using an outdated JSX transform. Update to the modern JSX transform for faster performance: https://react.dev/link/new-jsx-transform"
          )), hasValidKey(config) && (checkKeyStringCoercion(config.key), key = "" + config.key), config)
            hasOwnProperty.call(config, propName) && "key" !== propName && "__self" !== propName && "__source" !== propName && (i[propName] = config[propName]);
        var childrenLength = arguments.length - 2;
        if (1 === childrenLength) i.children = children;
        else if (1 < childrenLength) {
          for (var childArray = Array(childrenLength), _i = 0; _i < childrenLength; _i++)
            childArray[_i] = arguments[_i + 2];
          Object.freeze && Object.freeze(childArray);
          i.children = childArray;
        }
        if (type && type.defaultProps)
          for (propName in childrenLength = type.defaultProps, childrenLength)
            void 0 === i[propName] && (i[propName] = childrenLength[propName]);
        key && defineKeyPropWarningGetter(
          i,
          "function" === typeof type ? type.displayName || type.name || "Unknown" : type
        );
        (propName = 1e4 > ReactSharedInternals.recentlyCreatedOwnerStacks++) ? (childArray = Error.stackTraceLimit, Error.stackTraceLimit = 10, childrenLength = Error("react-stack-top-frame"), Error.stackTraceLimit = childArray) : childrenLength = unknownOwnerDebugStack;
        return ReactElement(
          type,
          key,
          i,
          getOwner(),
          childrenLength,
          propName ? createTask(getTaskName(type)) : unknownOwnerDebugTask
        );
      };
      exports.createRef = function() {
        var refObject = { current: null };
        Object.seal(refObject);
        return refObject;
      };
      exports.forwardRef = function(render) {
        null != render && render.$$typeof === REACT_MEMO_TYPE ? console.error(
          "forwardRef requires a render function but received a `memo` component. Instead of forwardRef(memo(...)), use memo(forwardRef(...))."
        ) : "function" !== typeof render ? console.error(
          "forwardRef requires a render function but was given %s.",
          null === render ? "null" : typeof render
        ) : 0 !== render.length && 2 !== render.length && console.error(
          "forwardRef render functions accept exactly two parameters: props and ref. %s",
          1 === render.length ? "Did you forget to use the ref parameter?" : "Any additional parameter will be undefined."
        );
        null != render && null != render.defaultProps && console.error(
          "forwardRef render functions do not support defaultProps. Did you accidentally pass a React component?"
        );
        var elementType = { $$typeof: REACT_FORWARD_REF_TYPE, render }, ownName;
        Object.defineProperty(elementType, "displayName", {
          enumerable: false,
          configurable: true,
          get: function() {
            return ownName;
          },
          set: function(name) {
            ownName = name;
            render.name || render.displayName || (Object.defineProperty(render, "name", { value: name }), render.displayName = name);
          }
        });
        return elementType;
      };
      exports.isValidElement = isValidElement;
      exports.lazy = function(ctor) {
        ctor = { _status: -1, _result: ctor };
        var lazyType = {
          $$typeof: REACT_LAZY_TYPE,
          _payload: ctor,
          _init: lazyInitializer
        }, ioInfo = {
          name: "lazy",
          start: -1,
          end: -1,
          value: null,
          owner: null,
          debugStack: Error("react-stack-top-frame"),
          debugTask: console.createTask ? console.createTask("lazy()") : null
        };
        ctor._ioInfo = ioInfo;
        lazyType._debugInfo = [{ awaited: ioInfo }];
        return lazyType;
      };
      exports.memo = function(type, compare) {
        null == type && console.error(
          "memo: The first argument must be a component. Instead received: %s",
          null === type ? "null" : typeof type
        );
        compare = {
          $$typeof: REACT_MEMO_TYPE,
          type,
          compare: void 0 === compare ? null : compare
        };
        var ownName;
        Object.defineProperty(compare, "displayName", {
          enumerable: false,
          configurable: true,
          get: function() {
            return ownName;
          },
          set: function(name) {
            ownName = name;
            type.name || type.displayName || (Object.defineProperty(type, "name", { value: name }), type.displayName = name);
          }
        });
        return compare;
      };
      exports.startTransition = startTransition;
      exports.unstable_useCacheRefresh = function() {
        return resolveDispatcher().useCacheRefresh();
      };
      exports.use = function(usable) {
        return resolveDispatcher().use(usable);
      };
      exports.useActionState = function(action, initialState, permalink) {
        return resolveDispatcher().useActionState(
          action,
          initialState,
          permalink
        );
      };
      exports.useCallback = function(callback, deps) {
        return resolveDispatcher().useCallback(callback, deps);
      };
      exports.useContext = function(Context) {
        var dispatcher = resolveDispatcher();
        Context.$$typeof === REACT_CONSUMER_TYPE && console.error(
          "Calling useContext(Context.Consumer) is not supported and will cause bugs. Did you mean to call useContext(Context) instead?"
        );
        return dispatcher.useContext(Context);
      };
      exports.useDebugValue = function(value, formatterFn) {
        return resolveDispatcher().useDebugValue(value, formatterFn);
      };
      exports.useDeferredValue = function(value, initialValue) {
        return resolveDispatcher().useDeferredValue(value, initialValue);
      };
      exports.useEffect = function(create, deps) {
        null == create && console.warn(
          "React Hook useEffect requires an effect callback. Did you forget to pass a callback to the hook?"
        );
        return resolveDispatcher().useEffect(create, deps);
      };
      exports.useEffectEvent = function(callback) {
        return resolveDispatcher().useEffectEvent(callback);
      };
      exports.useId = function() {
        return resolveDispatcher().useId();
      };
      exports.useImperativeHandle = function(ref, create, deps) {
        return resolveDispatcher().useImperativeHandle(ref, create, deps);
      };
      exports.useInsertionEffect = function(create, deps) {
        null == create && console.warn(
          "React Hook useInsertionEffect requires an effect callback. Did you forget to pass a callback to the hook?"
        );
        return resolveDispatcher().useInsertionEffect(create, deps);
      };
      exports.useLayoutEffect = function(create, deps) {
        null == create && console.warn(
          "React Hook useLayoutEffect requires an effect callback. Did you forget to pass a callback to the hook?"
        );
        return resolveDispatcher().useLayoutEffect(create, deps);
      };
      exports.useMemo = function(create, deps) {
        return resolveDispatcher().useMemo(create, deps);
      };
      exports.useOptimistic = function(passthrough, reducer) {
        return resolveDispatcher().useOptimistic(passthrough, reducer);
      };
      exports.useReducer = function(reducer, initialArg, init) {
        return resolveDispatcher().useReducer(reducer, initialArg, init);
      };
      exports.useRef = function(initialValue) {
        return resolveDispatcher().useRef(initialValue);
      };
      exports.useState = function(initialState) {
        return resolveDispatcher().useState(initialState);
      };
      exports.useSyncExternalStore = function(subscribe, getSnapshot, getServerSnapshot) {
        return resolveDispatcher().useSyncExternalStore(
          subscribe,
          getSnapshot,
          getServerSnapshot
        );
      };
      exports.useTransition = function() {
        return resolveDispatcher().useTransition();
      };
      exports.version = "19.3.1";
      "undefined" !== typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ && "function" === typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStop && __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStop(Error());
    })();
  }
});

// ../home/hatch/workspace/monosphere-audit/project/node_modules/react/index.js
var require_react = __commonJS({
  "../home/hatch/workspace/monosphere-audit/project/node_modules/react/index.js"(exports, module) {
    "use strict";
    if (process.env.NODE_ENV === "production") {
      module.exports = require_react_production();
    } else {
      module.exports = require_react_development();
    }
  }
});

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuStateCacheV2.ts
var gpgpuStateCacheV2_exports = {};
__export(gpgpuStateCacheV2_exports, {
  BAKE_SPLIT_DEFAULT_METHOD: () => BAKE_SPLIT_DEFAULT_METHOD,
  ORIENTATION_ENCODING: () => ORIENTATION_ENCODING,
  STATE_CACHE_FORMAT_V2: () => STATE_CACHE_FORMAT_V2,
  STATE_CACHE_PARKED_POSITION: () => STATE_CACHE_PARKED_POSITION,
  STATE_CACHE_V1_FORMAT: () => STATE_CACHE_V1_FORMAT,
  STATE_CACHE_V2_ORIENTED_RECOMMENDED_MAX_FRAMES: () => STATE_CACHE_V2_ORIENTED_RECOMMENDED_MAX_FRAMES,
  STATE_CACHE_V2_ORIENTED_RECOMMENDED_MAX_POINTS: () => STATE_CACHE_V2_ORIENTED_RECOMMENDED_MAX_POINTS,
  STATE_CACHE_VERSION_V2: () => STATE_CACHE_VERSION_V2,
  assembleStateCacheV2: () => assembleStateCacheV2,
  buildCheckpointRef: () => buildCheckpointRef,
  decodeStateCacheFramesV2: () => decodeStateCacheFramesV2,
  encodeStateCacheFramesV2: () => encodeStateCacheFramesV2,
  extractStateCacheFrameV2: () => extractStateCacheFrameV2,
  hashStateCacheFrameV2: () => hashStateCacheFrameV2,
  mergeBakeJobParts: () => mergeBakeJobParts,
  parseStateCacheManifestV2: () => parseStateCacheManifestV2,
  quatSlerp: () => quatSlerp,
  replaceBakeJobPart: () => replaceBakeJobPart,
  sampleStateCacheV2: () => sampleStateCacheV2,
  sampleStateCacheV2AtFrame: () => sampleStateCacheV2AtFrame,
  serializeStateCacheManifestV2: () => serializeStateCacheManifestV2,
  splitStateCacheV2: () => splitStateCacheV2,
  stateCacheFrameFloatCountV2: () => stateCacheFrameFloatCountV2,
  stateCacheFrameFloatV2: () => stateCacheFrameFloatV2,
  stateCacheStoredBinaryBytesV2: () => stateCacheStoredBinaryBytesV2,
  stateCacheStoredCountV2: () => stateCacheStoredCountV2,
  stateCacheV2ToPointCacheData: () => stateCacheV2ToPointCacheData,
  validateBakeJobDescriptor: () => validateBakeJobDescriptor,
  verifyCheckpointCanSeedInitialState: () => verifyCheckpointCanSeedInitialState
});

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/pointCache.ts
var import_react3 = __toESM(require_react(), 1);

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/attrPointCloud.ts
var import_react2 = __toESM(require_react(), 1);

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/dataTable.ts
var import_react = __toESM(require_react(), 1);

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/pointCache.ts
var POINT_CACHE_MAX_POINTS = 8192;
var POINT_CACHE_MAX_FRAMES = 240;
var PLATFORM_LITTLE_ENDIAN = new Uint16Array(new Uint8Array([1, 0]).buffer)[0] === 1;
function buildPointCache(manifest, frames, bundled = false, attrFrames = []) {
  const first = frames[0];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < first.length; i += 3) {
    const x = first[i];
    const y = first[i + 1];
    const z = first[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  let radius = 0;
  for (let i = 0; i < first.length; i += 3) {
    const dx = first[i] - center[0];
    const dy = first[i + 1] - center[1];
    const dz = first[i + 2] - center[2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > radius) radius = d;
  }
  const scale = radius > 0 ? 1 / radius : 0;
  const mins = [Infinity, Infinity, Infinity];
  const maxs = [-Infinity, -Infinity, -Infinity];
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i += 3) {
      for (let axis = 0; axis < 3; axis++) {
        const v = frame[i + axis];
        if (v < mins[axis]) mins[axis] = v;
        if (v > maxs[axis]) maxs[axis] = v;
      }
    }
  }
  const attrMins = [];
  const attrMaxs = [];
  for (const perAttr of attrFrames) {
    let mn = Infinity;
    let mx = -Infinity;
    for (const frameValues of perAttr) {
      for (let i = 0; i < frameValues.length; i++) {
        const v = frameValues[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
    }
    attrMins.push(Number.isFinite(mn) ? mn : 0);
    attrMaxs.push(Number.isFinite(mx) ? mx : 0);
  }
  return { manifest, frames, attrFrames, attrMins, attrMaxs, center, scale, mins, maxs, bundled };
}

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuStateCache.ts
var STATE_CACHE_FORMAT = "statecache-manifest-v1";
var STATE_CACHE_VERSION = 1;
var STATE_CACHE_MAX_POINTS = 65536;
var STATE_CACHE_MAX_FRAMES = 3600;
var STATE_CACHE_MAX_ATTRIBUTE_COLUMNS = 8;
var fail = (error) => ({ ok: false, error });
function hashStateCacheFrame(positions, velocities) {
  let h = 2166136261;
  const mix = (buf) => {
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 16777619);
    }
  };
  mix(positions);
  mix(velocities);
  return ("0000000" + (h >>> 0).toString(16)).slice(-8);
}
function assembleStateCache(args) {
  const { fps, texSize, frames } = args;
  const attributeNames = args.attributeNames ?? [];
  if (!Number.isFinite(fps) || fps <= 0) return fail("\u30AD\u30E3\u30C3\u30B7\u30E5\u306E fps \u306F 0 \u3088\u308A\u5927\u304D\u3044\u6570\u5024\u304C\u5FC5\u8981\u3067\u3059\u3002");
  if (!Number.isInteger(texSize) || texSize <= 0) return fail("\u30AD\u30E3\u30C3\u30B7\u30E5\u306E texSize \u306F 1 \u4EE5\u4E0A\u306E\u6574\u6570\u304C\u5FC5\u8981\u3067\u3059\u3002");
  const count = texSize * texSize;
  if (count > STATE_CACHE_MAX_POINTS) {
    return fail(`\u4E0A\u9650\u8D85\u904E\u306E\u305F\u3081\u4FDD\u5B58\u3067\u304D\u307E\u305B\u3093: \u70B9\u6570 ${count.toLocaleString()} \u304C\u4E0A\u9650 ${STATE_CACHE_MAX_POINTS.toLocaleString()} \u70B9\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002`);
  }
  if (frames.length === 0) return fail("\u30AD\u30E3\u30C3\u30B7\u30E5\u3059\u308B\u30D5\u30EC\u30FC\u30E0\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
  if (frames.length > STATE_CACHE_MAX_FRAMES) {
    return fail(`\u4E0A\u9650\u8D85\u904E\u306E\u305F\u3081\u4FDD\u5B58\u3067\u304D\u307E\u305B\u3093: \u30D5\u30EC\u30FC\u30E0\u6570 ${frames.length} \u304C\u4E0A\u9650 ${STATE_CACHE_MAX_FRAMES} \u30D5\u30EC\u30FC\u30E0\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002`);
  }
  if (attributeNames.length > STATE_CACHE_MAX_ATTRIBUTE_COLUMNS) {
    return fail(`\u4E0A\u9650\u8D85\u904E\u306E\u305F\u3081\u4FDD\u5B58\u3067\u304D\u307E\u305B\u3093: \u5C5E\u6027\u304C ${attributeNames.length} \u5217\u3042\u308A\u3001\u4E0A\u9650 ${STATE_CACHE_MAX_ATTRIBUTE_COLUMNS} \u5217\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002`);
  }
  const seen = /* @__PURE__ */ new Set();
  for (const name of attributeNames) {
    if (typeof name !== "string" || name.length === 0) return fail("\u5C5E\u6027\u540D\u304C\u4E0D\u6B63\u3067\u3059\u3002");
    const lowered = name.trim().toLowerCase();
    if (lowered === "x" || lowered === "y" || lowered === "z") return fail(`\u5C5E\u6027\u540D "${name}" \u306F\u4F4D\u7F6E\u306E\u5217\u3068\u91CD\u306A\u308A\u307E\u3059\u3002`);
    if (seen.has(lowered)) return fail(`\u5C5E\u6027\u540D "${name}" \u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059\u3002`);
    seen.add(lowered);
  }
  const positions = [];
  const velocities = [];
  const attrFrames = attributeNames.map(() => []);
  const frameHashes = [];
  for (let f = 0; f < frames.length; f++) {
    const frame = frames[f];
    if (frame.positions.length !== count * 4 || frame.velocities.length !== count * 4) {
      return fail(`\u30D5\u30EC\u30FC\u30E0 ${f} \u306E\u8AAD\u307F\u623B\u3057\u30D0\u30C3\u30D5\u30A1\u9577\u304C\u7C92\u5B50\u6570\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\uFF08\u4F4D\u7F6E ${frame.positions.length}\uFF0F\u901F\u5EA6 ${frame.velocities.length}\u3001\u671F\u5F85 ${count * 4}\uFF09\u3002`);
    }
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = frame.positions[i * 4];
      pos[i * 3 + 1] = frame.positions[i * 4 + 1];
      pos[i * 3 + 2] = frame.positions[i * 4 + 2];
      vel[i * 3] = frame.velocities[i * 4];
      vel[i * 3 + 1] = frame.velocities[i * 4 + 1];
      vel[i * 3 + 2] = frame.velocities[i * 4 + 2];
    }
    positions.push(pos);
    velocities.push(vel);
    frameHashes.push(hashStateCacheFrame(pos, vel));
    for (let a = 0; a < attributeNames.length; a++) {
      const values = frame.attributes?.[attributeNames[a]];
      if (!values || values.length !== count) {
        return fail(`\u30D5\u30EC\u30FC\u30E0 ${f} \u306E\u5C5E\u6027 "${attributeNames[a]}" \u304C\u7121\u3044\u304B\u3001\u9577\u3055\u304C\u7C92\u5B50\u6570\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002`);
      }
      attrFrames[a].push(new Float32Array(values));
    }
  }
  const manifest = {
    format: STATE_CACHE_FORMAT,
    version: STATE_CACHE_VERSION,
    fps,
    count,
    texSize,
    frameCount: frames.length,
    startFrame: args.startFrame ?? 0,
    loop: args.loop ?? true,
    interpolation: args.interpolation ?? "linear",
    coordinates: { up: "y", unit: "m" },
    attributes: [...attributeNames],
    frameHashes
  };
  return { ok: true, cache: { manifest, positions, velocities, attrFrames } };
}
function serializeStateCacheManifest(cache) {
  return JSON.stringify(cache.manifest);
}
function stateCacheFrameFloatCount(manifest) {
  return manifest.count * (6 + manifest.attributes.length);
}
function encodeStateCacheFrames(cache) {
  const { manifest } = cache;
  const perFrame = stateCacheFrameFloatCount(manifest);
  const out = new Float32Array(perFrame * manifest.frameCount);
  for (let f = 0; f < manifest.frameCount; f++) {
    let o = f * perFrame;
    out.set(cache.positions[f], o);
    o += manifest.count * 3;
    out.set(cache.velocities[f], o);
    o += manifest.count * 3;
    for (let a = 0; a < manifest.attributes.length; a++) {
      out.set(cache.attrFrames[a][f], o);
      o += manifest.count;
    }
  }
  return out.buffer;
}
function stateCacheToPointCacheData(cache) {
  const { manifest } = cache;
  if (manifest.count > POINT_CACHE_MAX_POINTS) {
    return { ok: false, error: `\u518D\u751F\u5074\u306E\u4E0A\u9650\u8D85\u904E\u306E\u305F\u3081\u5909\u63DB\u3067\u304D\u307E\u305B\u3093: \u70B9\u6570 ${manifest.count.toLocaleString()} \u304C\u518D\u751F\u4E0A\u9650 ${POINT_CACHE_MAX_POINTS.toLocaleString()} \u70B9\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002` };
  }
  if (manifest.frameCount > POINT_CACHE_MAX_FRAMES) {
    return { ok: false, error: `\u518D\u751F\u5074\u306E\u4E0A\u9650\u8D85\u904E\u306E\u305F\u3081\u5909\u63DB\u3067\u304D\u307E\u305B\u3093: \u30D5\u30EC\u30FC\u30E0\u6570 ${manifest.frameCount} \u304C\u518D\u751F\u4E0A\u9650 ${POINT_CACHE_MAX_FRAMES} \u30D5\u30EC\u30FC\u30E0\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002` };
  }
  const data = buildPointCache({
    format: "pointcache-manifest-v2",
    version: 2,
    fps: manifest.fps,
    count: manifest.count,
    startFrame: manifest.startFrame,
    frameCount: manifest.frameCount,
    loop: manifest.loop,
    interpolation: manifest.interpolation,
    coordinates: manifest.coordinates,
    attributes: manifest.attributes.map((name) => ({ name, type: "float", perFrame: true })),
    files: []
  }, cache.positions.map((p) => new Float32Array(p)), false, cache.attrFrames.map((perAttr) => perAttr.map((f) => new Float32Array(f))));
  return { ok: true, data };
}

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuRandom.ts
var DM_HASH11_GLSL = (
  /* glsl */
  `float dmHash11(float n) {
  vec3 p3 = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
`
);
var DM_HASH11_GLSL_INDENTED = DM_HASH11_GLSL.split("\n").map((line) => line.length > 0 ? `  ${line}` : line).join("\n");

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/expression.ts
var CONSTANTS = {
  pi: Math.PI,
  tau: Math.PI * 2,
  e: Math.E
};

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuDensity.ts
var DENSITY_VAR_NAME = "den";

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuAttributes.ts
var ATTR_SIM_VAR_NAMES = ["vel", "age", "rad"];
var ATTR_EXPR_RESERVED_NAMES = /* @__PURE__ */ new Set([
  "x",
  "t",
  "pi",
  "tau",
  "e",
  "abs",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "atan2",
  "sqrt",
  "pow",
  "exp",
  "log",
  "floor",
  "ceil",
  "round",
  "sign",
  "fract",
  "mod",
  "min",
  "max",
  "clamp",
  "lerp",
  "smoothstep",
  "p",
  ...ATTR_SIM_VAR_NAMES,
  DENSITY_VAR_NAME
]);

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuFieldInstances.ts
var FIELD_INSTANCE_MAX = 16;
var FIELD_LAYER_MAX = 8;
var FIELD_INSTANCE_TEXELS = 3;
var FIELD_LAYER_TEXELS = 1;
var COLUMN_TEX_WIDTH = 256;
function buildColumnLayout(requests) {
  const sections = [];
  let row = 0;
  for (const req of requests) {
    const texels = Math.max(0, Math.round(req.texels));
    sections.push({ id: req.id, offsetTexel: row * COLUMN_TEX_WIDTH, texels });
    row += Math.max(1, Math.ceil(texels / COLUMN_TEX_WIDTH));
  }
  return { width: COLUMN_TEX_WIDTH, height: Math.max(1, row), sections };
}
var FIELD_COLUMN_REQUESTS = [
  { id: "fields", texels: FIELD_INSTANCE_MAX * FIELD_INSTANCE_TEXELS },
  { id: "layers", texels: FIELD_LAYER_MAX * FIELD_LAYER_TEXELS }
];
var FIELD_COLUMN_LAYOUT = buildColumnLayout(FIELD_COLUMN_REQUESTS);
var FIELD_EXT_TEXELS_PER_INSTANCE = 3;
var FIELD_LAYER_EXT_TEXELS = 2;

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuColumnLayout.ts
var PATH_ASSET_MAX_PATHS = 8;
var PATH_ASSET_MAX_POINTS = 64;
var PATH_COLUMN_REQUESTS = [
  ...FIELD_COLUMN_REQUESTS,
  // Row-padded like B1's sections (only PATH_ASSET_MAX_PATHS
  // texels are written; the rest of the row stays zero), so
  // every section starts on a row boundary: fields 0, layers
  // 256, pathHeaders 512, pathPoints 768.
  { id: "pathHeaders", texels: COLUMN_TEX_WIDTH },
  { id: "pathPoints", texels: PATH_ASSET_MAX_PATHS * PATH_ASSET_MAX_POINTS }
];
var PATH_ASSET_COLUMN_LAYOUT = buildColumnLayout(PATH_COLUMN_REQUESTS);

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuEmitterList.ts
var EMITTER_LIST_MAX = 8;
var EMITTER_RECORD_TEXELS = 7;
var EMITTER_COLUMN_REQUESTS = [
  ...PATH_COLUMN_REQUESTS,
  { id: "emitters", texels: EMITTER_LIST_MAX * EMITTER_RECORD_TEXELS }
];
var EMITTER_COLUMN_LAYOUT = buildColumnLayout(EMITTER_COLUMN_REQUESTS);

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/steering.ts
var STEERING_PATH_MAX = 8;

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuDeformStack.ts
var DEFORM_MAX_OPS = 8;
var DEFORM_VEC4_PER_OP = 3;
var DEFORM_UNIFORM_VEC4S = DEFORM_MAX_OPS * DEFORM_VEC4_PER_OP;
var DEFORM_FFD_MAX_TEXELS = DEFORM_MAX_OPS * 64;

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuPathAssets.ts
var FIELD_EXT_COLUMN_REQUESTS = [
  ...EMITTER_COLUMN_REQUESTS,
  { id: "fieldExt", texels: FIELD_INSTANCE_MAX * FIELD_EXT_TEXELS_PER_INSTANCE },
  { id: "layerExt", texels: FIELD_LAYER_MAX * FIELD_LAYER_EXT_TEXELS }
];
var FIELD_EXT_COLUMN_LAYOUT = buildColumnLayout(FIELD_EXT_COLUMN_REQUESTS);
var DEFORM_COLUMN_REQUESTS = [
  ...FIELD_EXT_COLUMN_REQUESTS,
  { id: "deformFfd", texels: DEFORM_FFD_MAX_TEXELS }
];
var DEFORM_COLUMN_LAYOUT = buildColumnLayout(DEFORM_COLUMN_REQUESTS);

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuEmissionSource.ts
var EMIT_PATH_GLSL = (
  /* glsl */
  `
  // Path emission (Grammar 2.0 stage 2, E3): the JS twin is
  // samplePathAt in lib/gpgpuEmissionSource.ts \u2014 same table
  // walk, same segment expressions.
  vec3 kaloEmitPathPos(float u) {
    float target = clamp(u, 0.0, 1.0) * uEmitPathCum[${STEERING_PATH_MAX - 1}];
    int seg = 0;
    for (int i = 0; i < ${STEERING_PATH_MAX - 1}; i++) {
      if (i >= uEmitPathCount - 1) break;
      if (uEmitPathCum[i + 1] < target) seg = i + 1;
    }
    vec3 a = uEmitPath[seg];
    vec3 b = uEmitPath[seg + 1];
    float segLen = uEmitPathCum[seg + 1] - uEmitPathCum[seg];
    float f = segLen > 0.0 ? (target - uEmitPathCum[seg]) / segLen : 0.0;
    return a + (b - a) * f;
  }
`
);

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuDistribution.ts
var DIST_MAX_OPS = 8;
var DIST_GLSL = (
  /* glsl */
  `
vec3 kaloDistApply(vec3 p, float radius) {
  if (radius <= 0.0) return p;
  for (int i = 0; i < ${DIST_MAX_OPS}; i++) {
    if (i >= uDistOpCount) break;
    vec4 opv = uDistOps[i];
    int kind = int(opv.x + 0.5);
    if (kind == 3) {
      // cluster: azimuth snap in the XZ plane
      float theta = atan(p.z, p.x);
      float step = 6.2831853 / opv.y;
      float snapped = floor(theta / step + 0.5) * step;
      float delta = (snapped - theta) * opv.z;
      if (delta != 0.0) {
        float c = cos(delta);
        float s = sin(delta);
        p = vec3(p.x * c - p.z * s, p.y, p.x * s + p.z * c);
      }
      continue;
    }
    float len = length(p);
    if (len <= 1e-9) continue;
    float newLen = len;
    if (kind == 0) {
      // power
      newLen = radius * pow(len / radius, opv.y);
    } else if (kind == 1) {
      // invert
      newLen = radius - len;
    } else {
      // stratify
      float u = clamp(len / radius, 0.0, 1.0);
      newLen = radius * ((floor(u * opv.y) + 0.5) / opv.y);
    }
    p *= newLen / len;
  }
  return p;
}
`
);

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuInitialData.ts
function buildGpgpuInitialDataFromStateFrame(args) {
  const { count, positions, velocities, ages, orientations } = args;
  if (!Number.isInteger(count) || count <= 0) return null;
  if (positions.length !== count * 3 || velocities.length !== count * 3 || ages.length !== count) {
    return null;
  }
  if (orientations !== void 0 && orientations.length !== count * 4) {
    return null;
  }
  const posData = new Float32Array(count * 4);
  const velData = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    posData[i * 4] = positions[i * 3];
    posData[i * 4 + 1] = positions[i * 3 + 1];
    posData[i * 4 + 2] = positions[i * 3 + 2];
    posData[i * 4 + 3] = ages[i];
    velData[i * 4] = velocities[i * 3];
    velData[i * 4 + 1] = velocities[i * 3 + 1];
    velData[i * 4 + 2] = velocities[i * 3 + 2];
  }
  if (orientations === void 0) return { posData, velData };
  return { posData, velData, orientData: new Float32Array(orientations) };
}

// ../home/hatch/workspace/monosphere-audit/project-stage1-grammar2/lib/gpgpuStateCacheV2.ts
var STATE_CACHE_FORMAT_V2 = "statecache-manifest-v2";
var STATE_CACHE_VERSION_V2 = 2;
var STATE_CACHE_V1_FORMAT = "statecache-manifest-v1";
var ORIENTATION_ENCODING = "quat-f32x4";
var STATE_CACHE_V2_ORIENTED_RECOMMENDED_MAX_POINTS = 8192;
var STATE_CACHE_V2_ORIENTED_RECOMMENDED_MAX_FRAMES = 240;
var BAKE_SPLIT_DEFAULT_METHOD = "checkpoint-chain";
var fail2 = (error) => ({ ok: false, error });
function fnv1aOver(buffers) {
  let h = 2166136261;
  for (const buf of buffers) {
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 16777619);
    }
  }
  return ("0000000" + (h >>> 0).toString(16)).slice(-8);
}
function hashStateCacheFrameV2(positions, velocities, attrColumns, orientations) {
  const bufs = [positions, velocities, ...attrColumns];
  if (orientations) bufs.push(orientations);
  return fnv1aOver(bufs);
}
var STATE_CACHE_PARKED_POSITION = [0, -99999, 0];
function stateCacheStoredCountV2(manifest) {
  return manifest.validCount ?? manifest.count;
}
function storedPrefix(buf, perParticle, stored) {
  return buf.subarray(0, stored * perParticle);
}
function hashStoredFrameV2(stored, positions, velocities, attrColumns, orientations) {
  return hashStateCacheFrameV2(
    storedPrefix(positions, 3, stored),
    storedPrefix(velocities, 3, stored),
    attrColumns.map((c) => storedPrefix(c, 1, stored)),
    orientations ? storedPrefix(orientations, 4, stored) : orientations
  );
}
function expandStoredChannel(storedBuf, perParticle, stored, count, fill) {
  if (stored === count) return storedBuf;
  const out = new Float32Array(count * perParticle);
  out.set(storedBuf);
  if (fill) {
    for (let i = stored; i < count; i++) fill(out, i);
  }
  return out;
}
function validateAttributeDecls(decls) {
  if (decls.length > STATE_CACHE_MAX_ATTRIBUTE_COLUMNS) {
    return `\u4E0A\u9650\u8D85\u904E\u306E\u305F\u3081\u4FDD\u5B58\u3067\u304D\u307E\u305B\u3093: \u5C5E\u6027\u304C ${decls.length} \u5217\u3042\u308A\u3001\u4E0A\u9650 ${STATE_CACHE_MAX_ATTRIBUTE_COLUMNS} \u5217\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002`;
  }
  const seen = /* @__PURE__ */ new Set();
  for (const d of decls) {
    if (!d || typeof d.name !== "string" || d.name.length === 0) return "\u5C5E\u6027\u5BA3\u8A00\u306E name \u304C\u4E0D\u6B63\u3067\u3059\u3002";
    if (d.components !== 1) return `\u5C5E\u6027 "${d.name}" \u306E components \u306F 1 \u304C\u5FC5\u8981\u3067\u3059\uFF08\u73FE\u5728: ${String(d.components)}\uFF09\u3002\u3053\u306E\u5F62\u5F0F\u306F\u5358\u6210\u5206\u5217\u306E\u307F\u3092\u6271\u3044\u307E\u3059\u3002`;
    if (typeof d.source !== "string" || d.source.length === 0) return `\u5C5E\u6027 "${d.name}" \u306E source\uFF08\u7531\u6765\uFF09\u304C\u5BA3\u8A00\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002\u7531\u6765\u304C\u4E0D\u660E\u306A\u5C5E\u6027\u306F\u88DC\u5B8C\u305B\u305A\u62D2\u5426\u3057\u307E\u3059\u3002`;
    const lowered = d.name.trim().toLowerCase();
    if (lowered === "x" || lowered === "y" || lowered === "z") return `\u5C5E\u6027\u540D "${d.name}" \u306F\u4F4D\u7F6E\u306E\u5217\u3068\u91CD\u306A\u308A\u307E\u3059\u3002`;
    if (seen.has(lowered)) return `\u5C5E\u6027\u540D "${d.name}" \u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059\u3002`;
    seen.add(lowered);
  }
  return null;
}
function validateProvenance(p) {
  if (!p) return "\u6765\u6B74\uFF08provenance\uFF09\u304C\u5BA3\u8A00\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002v2 \u5F62\u5F0F\u3067\u306F\u8A2D\u5B9A\u30CF\u30C3\u30B7\u30E5\u30FB\u30B7\u30FC\u30C9\u30FB\u751F\u6210\u5668\u306E\u7248\u304C\u5FC5\u9808\u3067\u3059\u3002";
  if (typeof p.settingsHash !== "string" || p.settingsHash.length === 0) return "\u6765\u6B74\u306E settingsHash \u304C\u4E0D\u6B63\u3067\u3059\u3002";
  if (!Number.isInteger(p.seed)) return "\u6765\u6B74\u306E seed \u306F\u6574\u6570\u304C\u5FC5\u8981\u3067\u3059\u3002";
  if (typeof p.generator !== "string" || p.generator.length === 0) return "\u6765\u6B74\u306E generator \u304C\u4E0D\u6B63\u3067\u3059\u3002";
  if (typeof p.generatorVersion !== "string" || p.generatorVersion.length === 0) return "\u6765\u6B74\u306E generatorVersion \u304C\u4E0D\u6B63\u3067\u3059\u3002";
  return null;
}
function checkQuaternionBuffer(q, count, frame) {
  if (q.length !== count * 4) return `\u30D5\u30EC\u30FC\u30E0 ${frame} \u306E\u59FF\u52E2\u30D0\u30C3\u30D5\u30A1\u9577\u304C\u7C92\u5B50\u6570\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\uFF08${q.length}\u3001\u671F\u5F85 ${count * 4}\uFF09\u3002`;
  for (let i = 0; i < count; i++) {
    const x = q[i * 4];
    const y = q[i * 4 + 1];
    const z = q[i * 4 + 2];
    const w = q[i * 4 + 3];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) {
      return `\u30D5\u30EC\u30FC\u30E0 ${frame} \u306E\u59FF\u52E2 ${i} \u306B\u6709\u9650\u3067\u306A\u3044\u6210\u5206\u304C\u3042\u308A\u307E\u3059\u3002`;
    }
    const n = Math.hypot(x, y, z, w);
    if (Math.abs(n - 1) > 0.01) return `\u30D5\u30EC\u30FC\u30E0 ${frame} \u306E\u59FF\u52E2 ${i} \u306F\u6B63\u898F\u5316\u6E08\u307F\u30AF\u30A9\u30FC\u30BF\u30CB\u30AA\u30F3\u3067\u306F\u3042\u308A\u307E\u305B\u3093\uFF08\u30CE\u30EB\u30E0 ${n}\uFF09\u3002\u6B63\u898F\u5316\u306F\u8AAD\u307F\u624B\u304C\u52DD\u624B\u306B\u884C\u308F\u305A\u3001\u66F8\u304D\u51FA\u3057\u5074\u306E\u8CAC\u52D9\u3068\u3057\u307E\u3059\u3002`;
  }
  return null;
}
function assembleStateCacheV2(args) {
  const { fps, texSize, frames } = args;
  const attributeDecls = args.attributeDecls ?? [];
  if (!Number.isFinite(fps) || fps <= 0) return fail2("\u30AD\u30E3\u30C3\u30B7\u30E5\u306E fps \u306F 0 \u3088\u308A\u5927\u304D\u3044\u6570\u5024\u304C\u5FC5\u8981\u3067\u3059\u3002");
  if (!Number.isInteger(texSize) || texSize <= 0) return fail2("\u30AD\u30E3\u30C3\u30B7\u30E5\u306E texSize \u306F 1 \u4EE5\u4E0A\u306E\u6574\u6570\u304C\u5FC5\u8981\u3067\u3059\u3002");
  const count = texSize * texSize;
  if (count > STATE_CACHE_MAX_POINTS) {
    return fail2(`\u4E0A\u9650\u8D85\u904E\u306E\u305F\u3081\u4FDD\u5B58\u3067\u304D\u307E\u305B\u3093: \u70B9\u6570 ${count.toLocaleString()} \u304C\u4E0A\u9650 ${STATE_CACHE_MAX_POINTS.toLocaleString()} \u70B9\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002`);
  }
  let stored = count;
  if (args.validCount !== void 0) {
    if (!Number.isInteger(args.validCount) || args.validCount < 1) {
      return fail2(`\u4FDD\u5B58\u7C92\u5B50\u6570\uFF08validCount\uFF09\u306F 1 \u4EE5\u4E0A\u306E\u6574\u6570\u304C\u5FC5\u8981\u3067\u3059\uFF08${String(args.validCount)}\uFF09\u3002`);
    }
    if (args.validCount > count) {
      return fail2(`\u4FDD\u5B58\u7C92\u5B50\u6570\uFF08validCount\uFF09${args.validCount.toLocaleString()} \u304C\u7C92\u5B50\u6570 ${count.toLocaleString()} \u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002\u30D7\u30FC\u30EB\u3088\u308A\u591A\u3044\u4FDD\u5B58\u306F\u3067\u304D\u307E\u305B\u3093\u3002`);
    }
    stored = args.validCount;
  }
  if (frames.length === 0) return fail2("\u30AD\u30E3\u30C3\u30B7\u30E5\u3059\u308B\u30D5\u30EC\u30FC\u30E0\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
  if (frames.length > STATE_CACHE_MAX_FRAMES) {
    return fail2(`\u4E0A\u9650\u8D85\u904E\u306E\u305F\u3081\u4FDD\u5B58\u3067\u304D\u307E\u305B\u3093: \u30D5\u30EC\u30FC\u30E0\u6570 ${frames.length} \u304C\u4E0A\u9650 ${STATE_CACHE_MAX_FRAMES} \u30D5\u30EC\u30FC\u30E0\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002`);
  }
  const declError = validateAttributeDecls(attributeDecls);
  if (declError) return fail2(declError);
  const provError = validateProvenance(args.provenance);
  if (provError) return fail2(provError);
  const hasOrientation = args.orientations !== void 0 && args.orientations !== null;
  if (hasOrientation && args.orientations.length !== frames.length) {
    return fail2(`\u59FF\u52E2\u30C1\u30E3\u30F3\u30CD\u30EB\u306F\u5168\u30D5\u30EC\u30FC\u30E0\u5206\u304C\u5FC5\u8981\u3067\u3059\uFF08${args.orientations.length} \u30D5\u30EC\u30FC\u30E0\u5206\u3001\u671F\u5F85 ${frames.length}\uFF09\u3002\u4E00\u90E8\u306E\u30D5\u30EC\u30FC\u30E0\u3060\u3051\u59FF\u52E2\u304C\u3042\u308B\u72B6\u614B\u306F\u88DC\u5B8C\u3057\u307E\u305B\u3093\u3002`);
  }
  const positions = [];
  const velocities = [];
  const attrFrames = attributeDecls.map(() => []);
  const orientations = hasOrientation ? [] : null;
  const frameHashes = [];
  for (let f = 0; f < frames.length; f++) {
    const frame = frames[f];
    if (frame.positions.length !== count * 4 || frame.velocities.length !== count * 4) {
      return fail2(`\u30D5\u30EC\u30FC\u30E0 ${f} \u306E\u8AAD\u307F\u623B\u3057\u30D0\u30C3\u30D5\u30A1\u9577\u304C\u7C92\u5B50\u6570\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\uFF08\u4F4D\u7F6E ${frame.positions.length}\uFF0F\u901F\u5EA6 ${frame.velocities.length}\u3001\u671F\u5F85 ${count * 4}\uFF09\u3002`);
    }
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = frame.positions[i * 4];
      pos[i * 3 + 1] = frame.positions[i * 4 + 1];
      pos[i * 3 + 2] = frame.positions[i * 4 + 2];
      vel[i * 3] = frame.velocities[i * 4];
      vel[i * 3 + 1] = frame.velocities[i * 4 + 1];
      vel[i * 3 + 2] = frame.velocities[i * 4 + 2];
    }
    positions.push(pos);
    velocities.push(vel);
    const cols = [];
    for (let a = 0; a < attributeDecls.length; a++) {
      const values = frame.attributes?.[attributeDecls[a].name];
      if (!values || values.length !== count) {
        return fail2(`\u30D5\u30EC\u30FC\u30E0 ${f} \u306E\u5C5E\u6027 "${attributeDecls[a].name}" \u304C\u7121\u3044\u304B\u3001\u9577\u3055\u304C\u7C92\u5B50\u6570\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002\u5BA3\u8A00\u3055\u308C\u305F\u5C5E\u6027\u306F\u88DC\u5B8C\u3057\u307E\u305B\u3093\u3002`);
      }
      const col = new Float32Array(values);
      attrFrames[a].push(col);
      cols.push(col);
    }
    let orient = null;
    if (hasOrientation) {
      const src = args.orientations[f];
      const qErr = checkQuaternionBuffer(src, count, f);
      if (qErr) return fail2(qErr);
      orient = new Float32Array(src);
      orientations.push(orient);
    }
    frameHashes.push(hashStoredFrameV2(stored, pos, vel, cols, orient));
  }
  const manifest = {
    format: STATE_CACHE_FORMAT_V2,
    version: STATE_CACHE_VERSION_V2,
    fps,
    count,
    ...stored < count ? { validCount: stored } : {},
    texSize,
    frameCount: frames.length,
    startFrame: args.startFrame ?? 0,
    loop: args.loop ?? true,
    interpolation: args.interpolation ?? "linear",
    coordinates: { up: "y", unit: "m" },
    attributes: attributeDecls.map((d) => ({ ...d })),
    orientation: hasOrientation ? { encoding: ORIENTATION_ENCODING } : null,
    provenance: { ...args.provenance },
    frameHashes,
    sourceVersion: 2
  };
  return { ok: true, cache: { manifest, positions, velocities, attrFrames, orientations } };
}
function serializeStateCacheManifestV2(cache) {
  const { sourceVersion, ...rest } = cache.manifest;
  void sourceVersion;
  return JSON.stringify(rest);
}
function parseStateCacheManifestV2(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u3092 JSON \u3068\u3057\u3066\u8AAD\u3081\u307E\u305B\u3093\u3067\u3057\u305F\u3002" };
  }
  if (!raw || typeof raw !== "object") return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u304C JSON \u30AA\u30D6\u30B8\u30A7\u30AF\u30C8\u3067\u306F\u3042\u308A\u307E\u305B\u3093\u3002" };
  const m = raw;
  const isV2 = m.format === STATE_CACHE_FORMAT_V2;
  const isV1 = m.format === STATE_CACHE_V1_FORMAT;
  if (!isV2 && !isV1) {
    return { error: `\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E format \u304C "${STATE_CACHE_FORMAT_V2}" \u3067\u3082 "${STATE_CACHE_V1_FORMAT}" \u3067\u3082\u3042\u308A\u307E\u305B\u3093\uFF08"${String(m.format)}"\uFF09\u3002` };
  }
  if (isV2 && m.version !== STATE_CACHE_VERSION_V2) {
    return { error: `\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E version \u306F ${STATE_CACHE_VERSION_V2} \u304C\u5FC5\u8981\u3067\u3059\uFF08"${String(m.version)}"\uFF09\u3002` };
  }
  if (isV1 && m.version !== 1) {
    return { error: `v1 \u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E version \u306F 1 \u304C\u5FC5\u8981\u3067\u3059\uFF08"${String(m.version)}"\uFF09\u3002` };
  }
  const fps = m.fps;
  if (typeof fps !== "number" || !Number.isFinite(fps) || fps <= 0) {
    return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E fps \u306F 0 \u3088\u308A\u5927\u304D\u3044\u6570\u5024\u304C\u5FC5\u8981\u3067\u3059\u3002" };
  }
  const count = m.count;
  if (typeof count !== "number" || !Number.isInteger(count) || count <= 0) {
    return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E count \u306F 1 \u4EE5\u4E0A\u306E\u6574\u6570\u304C\u5FC5\u8981\u3067\u3059\u3002" };
  }
  if (count > STATE_CACHE_MAX_POINTS) {
    return { error: `\u4E0A\u9650\u8D85\u904E\u306E\u305F\u3081\u8AAD\u307F\u8FBC\u3081\u307E\u305B\u3093: \u70B9\u6570 ${count.toLocaleString()} \u304C\u4E0A\u9650 ${STATE_CACHE_MAX_POINTS.toLocaleString()} \u70B9\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002` };
  }
  const texSize = m.texSize;
  if (typeof texSize !== "number" || !Number.isInteger(texSize) || texSize <= 0 || texSize * texSize !== count) {
    return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E texSize \u304C count \u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002" };
  }
  let validCount;
  if (isV2 && m.validCount !== void 0) {
    if (typeof m.validCount !== "number" || !Number.isInteger(m.validCount) || m.validCount < 1) {
      return { error: `\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E validCount\uFF08\u4FDD\u5B58\u7C92\u5B50\u6570\uFF09\u306F 1 \u4EE5\u4E0A\u306E\u6574\u6570\u304C\u5FC5\u8981\u3067\u3059\uFF08${String(m.validCount)}\uFF09\u3002` };
    }
    if (m.validCount > count) {
      return { error: `\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E validCount\uFF08\u4FDD\u5B58\u7C92\u5B50\u6570\uFF09${m.validCount.toLocaleString()} \u304C count ${count.toLocaleString()} \u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002` };
    }
    if (m.validCount < count) validCount = m.validCount;
  }
  const frameCount = m.frameCount;
  if (typeof frameCount !== "number" || !Number.isInteger(frameCount) || frameCount <= 0) {
    return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E frameCount \u306F 1 \u4EE5\u4E0A\u306E\u6574\u6570\u304C\u5FC5\u8981\u3067\u3059\u3002" };
  }
  if (frameCount > STATE_CACHE_MAX_FRAMES) {
    return { error: `\u4E0A\u9650\u8D85\u904E\u306E\u305F\u3081\u8AAD\u307F\u8FBC\u3081\u307E\u305B\u3093: \u30D5\u30EC\u30FC\u30E0\u6570 ${frameCount} \u304C\u4E0A\u9650 ${STATE_CACHE_MAX_FRAMES} \u30D5\u30EC\u30FC\u30E0\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002` };
  }
  const startFrame = m.startFrame === void 0 ? 0 : m.startFrame;
  if (typeof startFrame !== "number" || !Number.isInteger(startFrame) || startFrame < 0) {
    return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E startFrame \u306F 0 \u4EE5\u4E0A\u306E\u6574\u6570\u304C\u5FC5\u8981\u3067\u3059\u3002" };
  }
  const loop = m.loop === void 0 ? true : m.loop;
  if (typeof loop !== "boolean") return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E loop \u306F\u771F\u507D\u5024\u304C\u5FC5\u8981\u3067\u3059\u3002" };
  const interpolation = m.interpolation === void 0 ? "linear" : m.interpolation;
  if (interpolation !== "linear" && interpolation !== "nearest") {
    return { error: '\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E interpolation \u306F "linear" \u304B "nearest" \u304C\u5FC5\u8981\u3067\u3059\u3002' };
  }
  let coordinates = { up: "y", unit: "m" };
  if (m.coordinates !== void 0) {
    if (!m.coordinates || typeof m.coordinates !== "object") return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E coordinates \u304C\u4E0D\u6B63\u3067\u3059\u3002" };
    const c = m.coordinates;
    const up = c.up === void 0 ? "y" : c.up;
    const unit = c.unit === void 0 ? "m" : c.unit;
    if (up !== "y" && up !== "z") return { error: '\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E coordinates.up \u306F "y" \u304B "z" \u304C\u5FC5\u8981\u3067\u3059\u3002' };
    if (typeof unit !== "string" || unit.length === 0) return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E coordinates.unit \u304C\u4E0D\u6B63\u3067\u3059\u3002" };
    coordinates = { up, unit };
  }
  const attributes = [];
  if (m.attributes !== void 0) {
    if (!Array.isArray(m.attributes)) return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E attributes \u306F\u914D\u5217\u304C\u5FC5\u8981\u3067\u3059\u3002" };
    for (const a of m.attributes) {
      if (isV1) {
        if (typeof a !== "string" || a.length === 0) return { error: "v1 \u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E attributes \u306F\u5C5E\u6027\u540D\u306E\u914D\u5217\u304C\u5FC5\u8981\u3067\u3059\u3002" };
        attributes.push({ name: a, components: 1, source: "legacy-v1" });
      } else {
        if (!a || typeof a !== "object") return { error: "v2 \u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E attributes \u306F {name, components, source} \u306E\u914D\u5217\u304C\u5FC5\u8981\u3067\u3059\u3002" };
        const d = a;
        attributes.push({ name: d.name, components: d.components, source: d.source });
      }
    }
  }
  const declError = validateAttributeDecls(attributes);
  if (declError) return { error: declError };
  let orientation = null;
  if (isV2 && m.orientation !== void 0 && m.orientation !== null) {
    if (typeof m.orientation !== "object") return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E orientation \u304C\u4E0D\u6B63\u3067\u3059\u3002" };
    const enc = m.orientation.encoding;
    if (enc !== ORIENTATION_ENCODING) {
      return { error: `\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E orientation.encoding \u306F "${ORIENTATION_ENCODING}" \u304C\u5FC5\u8981\u3067\u3059\uFF08"${String(enc)}"\uFF09\u3002\u672A\u77E5\u306E\u7B26\u53F7\u5316\u306F\u88DC\u5B8C\u305B\u305A\u62D2\u5426\u3057\u307E\u3059\u3002` };
    }
    orientation = { encoding: ORIENTATION_ENCODING };
  }
  let provenance = null;
  if (isV2) {
    if (!m.provenance || typeof m.provenance !== "object") {
      return { error: "v2 \u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306B\u306F\u6765\u6B74\uFF08provenance\uFF09\u304C\u5FC5\u9808\u3067\u3059\u3002\u6765\u6B74\u306E\u306A\u3044 v2 \u30D5\u30A1\u30A4\u30EB\u306F\u53D7\u7406\u3057\u307E\u305B\u3093\u3002" };
    }
    const p = m.provenance;
    provenance = {
      settingsHash: p.settingsHash,
      seed: p.seed,
      generator: p.generator,
      generatorVersion: p.generatorVersion
    };
    const provError = validateProvenance(provenance);
    if (provError) return { error: provError };
  }
  const frameHashes = m.frameHashes;
  if (!Array.isArray(frameHashes) || frameHashes.length !== frameCount || frameHashes.some((h) => typeof h !== "string")) {
    return { error: "\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u306E frameHashes \u304C frameCount \u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002" };
  }
  return {
    manifest: {
      format: isV2 ? STATE_CACHE_FORMAT_V2 : STATE_CACHE_V1_FORMAT,
      version: isV2 ? STATE_CACHE_VERSION_V2 : 1,
      fps,
      count,
      ...validCount !== void 0 ? { validCount } : {},
      texSize,
      frameCount,
      startFrame,
      loop,
      interpolation,
      coordinates,
      attributes,
      orientation,
      provenance,
      frameHashes,
      sourceVersion: isV2 ? 2 : 1
    }
  };
}
function stateCacheFrameFloatCountV2(manifest) {
  return stateCacheStoredCountV2(manifest) * (6 + manifest.attributes.length + (manifest.orientation ? 4 : 0));
}
function stateCacheStoredBinaryBytesV2(manifest) {
  return stateCacheFrameFloatCountV2(manifest) * 4 * manifest.frameCount;
}
function encodeStateCacheFramesV2(cache) {
  const { manifest } = cache;
  const stored = stateCacheStoredCountV2(manifest);
  const perFrame = stateCacheFrameFloatCountV2(manifest);
  const out = new Float32Array(perFrame * manifest.frameCount);
  for (let f = 0; f < manifest.frameCount; f++) {
    let o = f * perFrame;
    out.set(storedPrefix(cache.positions[f], 3, stored), o);
    o += stored * 3;
    out.set(storedPrefix(cache.velocities[f], 3, stored), o);
    o += stored * 3;
    for (let a = 0; a < manifest.attributes.length; a++) {
      out.set(storedPrefix(cache.attrFrames[a][f], 1, stored), o);
      o += stored;
    }
    if (manifest.orientation) {
      if (!cache.orientations) throw new Error("orientation declared but no orientation data");
      out.set(storedPrefix(cache.orientations[f], 4, stored), o);
      o += stored * 4;
    }
  }
  return out.buffer;
}
function decodeStateCacheFramesV2(manifest, buffer) {
  const perFrame = stateCacheFrameFloatCountV2(manifest);
  const expectedBytes = perFrame * manifest.frameCount * 4;
  if (buffer.byteLength !== expectedBytes) {
    return fail2(`\u30D5\u30EC\u30FC\u30E0\u30C7\u30FC\u30BF\u306E\u30D0\u30A4\u30C8\u9577\u304C\u4E00\u81F4\u3057\u307E\u305B\u3093\uFF08${buffer.byteLength} \u30D0\u30A4\u30C8\u3001\u671F\u5F85 ${expectedBytes} \u30D0\u30A4\u30C8\uFF09\u3002`);
  }
  const { count } = manifest;
  const stored = stateCacheStoredCountV2(manifest);
  const all = new Float32Array(buffer);
  const positions = [];
  const velocities = [];
  const attrFrames = manifest.attributes.map(() => []);
  const orientations = manifest.orientation ? [] : null;
  for (let f = 0; f < manifest.frameCount; f++) {
    let o = f * perFrame;
    const posStored = all.slice(o, o + stored * 3);
    o += stored * 3;
    const velStored = all.slice(o, o + stored * 3);
    o += stored * 3;
    const colsStored = [];
    for (let a = 0; a < manifest.attributes.length; a++) {
      colsStored.push(all.slice(o, o + stored));
      o += stored;
    }
    let orientStored = null;
    if (manifest.orientation) {
      orientStored = all.slice(o, o + stored * 4);
      o += stored * 4;
    }
    const hash = manifest.sourceVersion === 1 ? hashStateCacheFrame(posStored, velStored) : hashStateCacheFrameV2(posStored, velStored, colsStored, orientStored);
    if (hash !== manifest.frameHashes[f]) {
      return fail2(`\u30D5\u30EC\u30FC\u30E0 ${f} \u306E\u30CF\u30C3\u30B7\u30E5\u304C\u4E00\u81F4\u3057\u307E\u305B\u3093\uFF08\u30C7\u30FC\u30BF\u304C\u58CA\u308C\u3066\u3044\u308B\u304B\u3001\u30DE\u30CB\u30D5\u30A7\u30B9\u30C8\u3068\u5BFE\u5FDC\u3057\u3066\u3044\u307E\u305B\u3093\uFF09\u3002`);
    }
    positions.push(expandStoredChannel(posStored, 3, stored, count, (out, i) => {
      out[i * 3] = STATE_CACHE_PARKED_POSITION[0];
      out[i * 3 + 1] = STATE_CACHE_PARKED_POSITION[1];
      out[i * 3 + 2] = STATE_CACHE_PARKED_POSITION[2];
    }));
    velocities.push(expandStoredChannel(velStored, 3, stored, count));
    for (let a = 0; a < manifest.attributes.length; a++) {
      attrFrames[a].push(expandStoredChannel(colsStored[a], 1, stored, count));
    }
    if (orientations && orientStored) {
      orientations.push(expandStoredChannel(orientStored, 4, stored, count, (out, i) => {
        out[i * 4 + 3] = 1;
      }));
    }
  }
  return { ok: true, cache: { manifest, positions, velocities, attrFrames, orientations } };
}
function quatSlerp(a, b, t) {
  let bx = b[0];
  let by = b[1];
  let bz = b[2];
  let bw = b[3];
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    const x = a[0] + (bx - a[0]) * t;
    const y = a[1] + (by - a[1]) * t;
    const z = a[2] + (bz - a[2]) * t;
    const w = a[3] + (bw - a[3]) * t;
    const n = Math.hypot(x, y, z, w) || 1;
    return [x / n, y / n, z / n, w / n];
  }
  const theta = Math.acos(Math.min(1, dot));
  const sinTheta = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sinTheta;
  const wb = Math.sin(t * theta) / sinTheta;
  return [
    a[0] * wa + bx * wb,
    a[1] * wa + by * wb,
    a[2] * wa + bz * wb,
    a[3] * wa + bw * wb
  ];
}
function stateCacheFrameFloatV2(cache, timeSeconds, loop) {
  const { frameCount, fps } = cache.manifest;
  if (frameCount <= 1) return 0;
  const raw = Math.max(0, timeSeconds) * fps;
  if (loop) {
    const wrapped = raw % frameCount;
    return wrapped < 0 ? wrapped + frameCount : wrapped;
  }
  return Math.min(raw, frameCount - 1);
}
function sampleLinear(frames, frameFloat, interpolation, out) {
  const last = frames.length - 1;
  if (interpolation === "nearest" || last === 0) {
    out.set(frames[Math.min(last, Math.max(0, Math.round(frameFloat)))]);
    return;
  }
  const lo = Math.min(last, Math.floor(frameFloat));
  const hi = Math.min(last, lo + 1);
  const t = Math.min(1, Math.max(0, frameFloat - lo));
  const a = frames[lo];
  const b = frames[hi];
  for (let i = 0; i < out.length; i++) out[i] = a[i] + (b[i] - a[i]) * t;
}
function sampleStateCacheV2(cache, timeSeconds, loop) {
  return sampleStateCacheV2AtFrame(cache, stateCacheFrameFloatV2(cache, timeSeconds, loop));
}
function sampleStateCacheV2AtFrame(cache, frameFloat) {
  const { manifest } = cache;
  const positions = new Float32Array(manifest.count * 3);
  const velocities = new Float32Array(manifest.count * 3);
  sampleLinear(cache.positions, frameFloat, manifest.interpolation, positions);
  sampleLinear(cache.velocities, frameFloat, manifest.interpolation, velocities);
  const orientations = new Float32Array(manifest.count * 4);
  if (!manifest.orientation || !cache.orientations) {
    for (let i = 0; i < manifest.count; i++) orientations[i * 4 + 3] = 1;
    return { positions, velocities, orientations, hasOrientation: false };
  }
  const last = cache.orientations.length - 1;
  if (manifest.interpolation === "nearest" || last === 0) {
    orientations.set(cache.orientations[Math.min(last, Math.max(0, Math.round(frameFloat)))]);
    return { positions, velocities, orientations, hasOrientation: true };
  }
  const lo = Math.min(last, Math.floor(frameFloat));
  const hi = Math.min(last, lo + 1);
  const t = Math.min(1, Math.max(0, frameFloat - lo));
  const qa = cache.orientations[lo];
  const qb = cache.orientations[hi];
  for (let i = 0; i < manifest.count; i++) {
    const q = quatSlerp(
      [qa[i * 4], qa[i * 4 + 1], qa[i * 4 + 2], qa[i * 4 + 3]],
      [qb[i * 4], qb[i * 4 + 1], qb[i * 4 + 2], qb[i * 4 + 3]],
      t
    );
    orientations.set(q, i * 4);
  }
  return { positions, velocities, orientations, hasOrientation: true };
}
function stateCacheV2ToPointCacheData(cache) {
  const v1Shape = {
    manifest: {
      format: "statecache-manifest-v1",
      version: 1,
      fps: cache.manifest.fps,
      count: cache.manifest.count,
      texSize: cache.manifest.texSize,
      frameCount: cache.manifest.frameCount,
      startFrame: cache.manifest.startFrame,
      loop: cache.manifest.loop,
      interpolation: cache.manifest.interpolation,
      coordinates: cache.manifest.coordinates,
      attributes: cache.manifest.attributes.map((d) => d.name),
      frameHashes: cache.manifest.frameHashes
    },
    positions: cache.positions,
    velocities: cache.velocities,
    attrFrames: cache.attrFrames
  };
  const conv = stateCacheToPointCacheData(v1Shape);
  if (!conv.ok) return conv;
  const dropped = !!cache.manifest.orientation;
  return {
    ok: true,
    data: conv.data,
    droppedOrientation: dropped,
    note: dropped ? "\u59FF\u52E2\u30C1\u30E3\u30F3\u30CD\u30EB\u306F pointCache \u5F62\u5F0F\u306B\u8F09\u3089\u306A\u3044\u305F\u3081\u5909\u63DB\u3067\u843D\u3068\u3057\u307E\u3057\u305F\u3002\u59FF\u52E2\u3092\u4F7F\u3046\u518D\u751F\u306F\u72B6\u614B\u30AD\u30E3\u30C3\u30B7\u30E5\u5C02\u7528\u306E\u518D\u751F\u8DEF\u3067\u306E\u307F\u884C\u3048\u307E\u3059\u3002" : "\u59FF\u52E2\u30C1\u30E3\u30F3\u30CD\u30EB\u306F\u5BA3\u8A00\u3055\u308C\u3066\u3044\u306A\u3044\u305F\u3081\u3001\u843D\u3068\u3057\u305F\u30C7\u30FC\u30BF\u306F\u3042\u308A\u307E\u305B\u3093\u3002"
  };
}
function extractStateCacheFrameV2(cache, frameIndex) {
  const { manifest } = cache;
  if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= manifest.frameCount) {
    return fail2(`\u30D5\u30EC\u30FC\u30E0 ${frameIndex} \u306F\u30AD\u30E3\u30C3\u30B7\u30E5\u306E\u7BC4\u56F2\u5916\u3067\u3059\uFF080\u301C${manifest.frameCount - 1}\uFF09\u3002`);
  }
  const pick = (arr) => arr ? [arr[frameIndex]] : null;
  return {
    ok: true,
    cache: {
      manifest: {
        ...manifest,
        attributes: manifest.attributes.map((d) => ({ ...d })),
        orientation: manifest.orientation ? { ...manifest.orientation } : null,
        provenance: manifest.provenance ? { ...manifest.provenance } : null,
        frameCount: 1,
        startFrame: manifest.startFrame + frameIndex,
        frameHashes: [manifest.frameHashes[frameIndex]]
      },
      positions: [cache.positions[frameIndex].slice()],
      velocities: [cache.velocities[frameIndex].slice()],
      attrFrames: cache.attrFrames.map((per) => [per[frameIndex].slice()]),
      orientations: pick(cache.orientations)
    }
  };
}
function buildCheckpointRef(cache, frameIndex, ref) {
  return { ref, hash: cache.manifest.frameHashes[frameIndex], frameIndex: cache.manifest.startFrame + frameIndex };
}
function verifyCheckpointCanSeedInitialState(checkpoint) {
  const { manifest } = checkpoint;
  if (manifest.frameCount !== 1) {
    return { ok: false, error: `\u30C1\u30A7\u30C3\u30AF\u30DD\u30A4\u30F3\u30C8\u306F\u5358\u4E00\u30D5\u30EC\u30FC\u30E0\u3067\u306A\u3051\u308C\u3070\u306A\u308A\u307E\u305B\u3093\uFF08${manifest.frameCount} \u30D5\u30EC\u30FC\u30E0\uFF09\u3002` };
  }
  const ageIndex = manifest.attributes.findIndex((d) => d.name.trim().toLowerCase() === "age");
  if (ageIndex < 0) {
    return { ok: false, error: "\u30C1\u30A7\u30C3\u30AF\u30DD\u30A4\u30F3\u30C8\u306B age \u5C5E\u6027\u304C\u7121\u3044\u305F\u3081\u3001S1 \u306E\u521D\u671F\u72B6\u614B\u5FA9\u5143\uFF08\u4F4D\u7F6E\u30C6\u30AF\u30B9\u30C1\u30E3\u306E w \u30EC\u30FC\u30F3\uFF1D\u5E74\u9F62\uFF09\u306B\u4F7F\u3048\u307E\u305B\u3093\u3002\u7121\u3044\u72B6\u614B\u306F\u4F5C\u308A\u307E\u305B\u3093\u3002" };
  }
  const ages = checkpoint.attrFrames[ageIndex][0];
  const initial = buildGpgpuInitialDataFromStateFrame({
    count: manifest.count,
    positions: checkpoint.positions[0],
    velocities: checkpoint.velocities[0],
    ages
  });
  if (!initial) return { ok: false, error: "\u30C1\u30A7\u30C3\u30AF\u30DD\u30A4\u30F3\u30C8\u306E\u30D0\u30C3\u30D5\u30A1\u9577\u304C\u7C92\u5B50\u6570\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002" };
  for (let i = 0; i < manifest.count; i++) {
    if (initial.posData[i * 4] !== checkpoint.positions[0][i * 3] || initial.posData[i * 4 + 1] !== checkpoint.positions[0][i * 3 + 1] || initial.posData[i * 4 + 2] !== checkpoint.positions[0][i * 3 + 2] || initial.posData[i * 4 + 3] !== ages[i] || initial.velData[i * 4] !== checkpoint.velocities[0][i * 3] || initial.velData[i * 4 + 1] !== checkpoint.velocities[0][i * 3 + 1] || initial.velData[i * 4 + 2] !== checkpoint.velocities[0][i * 3 + 2]) {
      return { ok: false, error: `\u30C1\u30A7\u30C3\u30AF\u30DD\u30A4\u30F3\u30C8\u306E\u7C92\u5B50 ${i} \u304C S1 \u5909\u63DB\u3067\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002` };
    }
  }
  return { ok: true, positions: checkpoint.positions[0], velocities: checkpoint.velocities[0], ages };
}
function validateBakeJobDescriptor(job) {
  if (!job || typeof job.jobId !== "string" || job.jobId.length === 0) return { ok: false, error: "\u30B8\u30E7\u30D6\u8A18\u8FF0\u306E jobId \u304C\u4E0D\u6B63\u3067\u3059\u3002" };
  if (!job.sceneRef || typeof job.sceneRef.hash !== "string" || job.sceneRef.hash.length === 0) {
    return { ok: false, error: `\u30B8\u30E7\u30D6 "${job.jobId}" \u306E sceneRef.hash \u304C\u3042\u308A\u307E\u305B\u3093\u3002\u8A2D\u5B9A\u30CF\u30C3\u30B7\u30E5\u304C\u4E00\u81F4\u3057\u306A\u3044\u5834\u9762\u3067\u306F\u5B9F\u884C\u3057\u307E\u305B\u3093\u3002` };
  }
  const [s, e] = job.frameRange ?? [];
  if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e <= s) {
    return { ok: false, error: `\u30B8\u30E7\u30D6 "${job.jobId}" \u306E frameRange \u306F [\u958B\u59CB, \u7D42\u4E86) \u3067\u958B\u59CB < \u7D42\u4E86\u306E\u6574\u6570\u304C\u5FC5\u8981\u3067\u3059\uFF08[${String(s)}, ${String(e)})\uFF09\u3002` };
  }
  if (job.startMode !== "fromInitial" && job.startMode !== "fromCheckpoint") {
    return { ok: false, error: `\u30B8\u30E7\u30D6 "${job.jobId}" \u306E startMode \u304C\u4E0D\u6B63\u3067\u3059\u3002` };
  }
  if (job.startMode === "fromCheckpoint") {
    if (!job.checkpointRef || typeof job.checkpointRef.hash !== "string" || job.checkpointRef.hash.length === 0) {
      return { ok: false, error: `\u30B8\u30E7\u30D6 "${job.jobId}" \u306F fromCheckpoint \u3067\u3059\u304C checkpointRef\uFF08\u5883\u754C\u30D5\u30EC\u30FC\u30E0\u306E\u53C2\u7167\u3068\u30CF\u30C3\u30B7\u30E5\uFF09\u304C\u3042\u308A\u307E\u305B\u3093\u3002` };
    }
    if (job.checkpointRef.frameIndex !== s - 1 && job.checkpointRef.frameIndex !== s) {
      return { ok: false, error: `\u30B8\u30E7\u30D6 "${job.jobId}" \u306E checkpointRef.frameIndex (${job.checkpointRef.frameIndex}) \u304C\u62C5\u5F53\u7BC4\u56F2\u306E\u5883\u754C\uFF08${s - 1} \u307E\u305F\u306F ${s}\uFF09\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002` };
    }
  }
  if (!Number.isInteger(job.seed)) return { ok: false, error: `\u30B8\u30E7\u30D6 "${job.jobId}" \u306E seed \u306F\u6574\u6570\u304C\u5FC5\u8981\u3067\u3059\u3002\u30B8\u30E7\u30D6\u9593\u3067\u540C\u4E00\u3067\u306A\u3051\u308C\u3070\u306A\u308A\u307E\u305B\u3093\u3002` };
  if (!Array.isArray(job.attributes) || job.attributes.some((a) => typeof a !== "string" || a.length === 0)) {
    return { ok: false, error: `\u30B8\u30E7\u30D6 "${job.jobId}" \u306E attributes \u304C\u4E0D\u6B63\u3067\u3059\u3002` };
  }
  if (new Set(job.attributes).size !== job.attributes.length) {
    return { ok: false, error: `\u30B8\u30E7\u30D6 "${job.jobId}" \u306E attributes \u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059\u3002` };
  }
  if (typeof job.outputRef !== "string" || job.outputRef.length === 0) {
    return { ok: false, error: `\u30B8\u30E7\u30D6 "${job.jobId}" \u306E outputRef \u304C\u4E0D\u6B63\u3067\u3059\u3002` };
  }
  const method = job.method ?? BAKE_SPLIT_DEFAULT_METHOD;
  if (method !== "checkpoint-chain" && method !== "independent-recompute") {
    return { ok: false, error: `\u30B8\u30E7\u30D6 "${job.jobId}" \u306E method \u304C\u4E0D\u6B63\u3067\u3059\u3002` };
  }
  if (method === "independent-recompute" && job.startMode !== "fromInitial") {
    return { ok: false, error: `\u30B8\u30E7\u30D6 "${job.jobId}": \u65B9\u5F0FB\uFF08\u72EC\u7ACB\u518D\u8A08\u7B97\uFF09\u306F fromInitial \u3067\u306E\u307F\u610F\u5473\u3092\u6301\u3061\u307E\u3059\u3002\u65B9\u5F0FB\u306F\u65E2\u5B9A\u3067\u306F\u306A\u304F\u3001\u540C\u4E00\u7AEF\u672B\u30FB\u540C\u4E00\u7248\u3067\u306E\u518D\u5B9F\u884C\u306B\u9650\u308A\u307E\u3059\u3002` };
  }
  return { ok: true, job };
}
function splitStateCacheV2(cache, ranges) {
  const { manifest } = cache;
  if (ranges.length === 0) return { ok: false, error: "\u5206\u5272\u7BC4\u56F2\u304C\u7A7A\u3067\u3059\u3002" };
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  let cursor = 0;
  for (const [s, e] of sorted) {
    if (!Number.isInteger(s) || !Number.isInteger(e) || e <= s) {
      return { ok: false, error: `\u5206\u5272\u7BC4\u56F2 [${s}, ${e}) \u304C\u4E0D\u6B63\u3067\u3059\u3002` };
    }
    if (s !== cursor) {
      return { ok: false, error: s > cursor ? `\u5206\u5272\u7BC4\u56F2\u306B\u6B20\u3051\u304C\u3042\u308A\u307E\u3059\uFF08\u30D5\u30EC\u30FC\u30E0 ${cursor} \u304B\u3089 ${s} \u306E\u624B\u524D\u307E\u3067\u304C\u3069\u306E\u7BC4\u56F2\u306B\u3082\u542B\u307E\u308C\u307E\u305B\u3093\uFF09\u3002\u6B20\u3051\u306F\u88DC\u5B8C\u3057\u307E\u305B\u3093\u3002` : `\u5206\u5272\u7BC4\u56F2\u304C\u91CD\u306A\u3063\u3066\u3044\u307E\u3059\uFF08\u30D5\u30EC\u30FC\u30E0 ${s} \u306F\u524D\u306E\u7BC4\u56F2\u3068\u91CD\u306A\u308A\u307E\u3059\uFF09\u3002` };
    }
    cursor = e;
  }
  if (cursor !== manifest.frameCount) {
    return { ok: false, error: `\u5206\u5272\u7BC4\u56F2\u306E\u7D42\u7AEF ${cursor} \u304C\u30AD\u30E3\u30C3\u30B7\u30E5\u306E\u30D5\u30EC\u30FC\u30E0\u6570 ${manifest.frameCount} \u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002` };
  }
  const parts = sorted.map(([s, e]) => ({
    manifest: {
      ...manifest,
      attributes: manifest.attributes.map((d) => ({ ...d })),
      orientation: manifest.orientation ? { ...manifest.orientation } : null,
      provenance: manifest.provenance ? { ...manifest.provenance } : null,
      frameCount: e - s,
      startFrame: manifest.startFrame + s,
      frameHashes: manifest.frameHashes.slice(s, e)
    },
    positions: cache.positions.slice(s, e).map((a) => a.slice()),
    velocities: cache.velocities.slice(s, e).map((a) => a.slice()),
    attrFrames: cache.attrFrames.map((per) => per.slice(s, e).map((a) => a.slice())),
    orientations: cache.orientations ? cache.orientations.slice(s, e).map((a) => a.slice()) : null
  }));
  return { ok: true, parts };
}
function mergeBakeJobParts(parts) {
  if (parts.length === 0) return fail2("\u7D71\u5408\u3059\u308B\u90E8\u5206\u30AD\u30E3\u30C3\u30B7\u30E5\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
  for (const p of parts) {
    const v = validateBakeJobDescriptor(p.job);
    if (!v.ok) return fail2(v.error);
  }
  const sorted = [...parts].sort((a, b) => a.job.frameRange[0] - b.job.frameRange[0]);
  const first = sorted[0];
  const sceneHash = first.job.sceneRef.hash;
  const seed = first.job.seed;
  const m0 = first.cache.manifest;
  if (m0.sourceVersion !== 2 || !m0.provenance) {
    return fail2("\u7D71\u5408\u3067\u304D\u308B\u306E\u306F v2 \u5F62\u5F0F\uFF08\u6765\u6B74\u3064\u304D\uFF09\u306E\u90E8\u5206\u30AD\u30E3\u30C3\u30B7\u30E5\u3060\u3051\u3067\u3059\u3002");
  }
  if (m0.provenance.settingsHash !== sceneHash || m0.provenance.seed !== seed) {
    return fail2(`\u30B8\u30E7\u30D6 "${first.job.jobId}" \u306E\u6765\u6B74\uFF08\u8A2D\u5B9A\u30CF\u30C3\u30B7\u30E5\uFF0F\u30B7\u30FC\u30C9\uFF09\u304C\u30B8\u30E7\u30D6\u8A18\u8FF0\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002`);
  }
  let cursor = first.job.frameRange[0];
  const positions = [];
  const velocities = [];
  const attrFrames = m0.attributes.map(() => []);
  const orientations = m0.orientation ? [] : null;
  const frameHashes = [];
  for (let idx = 0; idx < sorted.length; idx++) {
    const { job, cache } = sorted[idx];
    const m = cache.manifest;
    if (job.sceneRef.hash !== sceneHash) {
      return fail2(`\u30B8\u30E7\u30D6 "${job.jobId}" \u306E sceneRef \u30CF\u30C3\u30B7\u30E5\u304C\u4ED6\u306E\u30B8\u30E7\u30D6\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002\u8A2D\u5B9A\u304C\u9055\u3046\u30B8\u30E7\u30D6\u306E\u7D50\u679C\u306F\u7D71\u5408\u3057\u307E\u305B\u3093\u3002`);
    }
    if (job.seed !== seed) {
      return fail2(`\u30B8\u30E7\u30D6 "${job.jobId}" \u306E seed \u304C\u4ED6\u306E\u30B8\u30E7\u30D6\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\uFF08${job.seed} \u2260 ${seed}\uFF09\u3002`);
    }
    if (!m.provenance || m.provenance.settingsHash !== sceneHash || m.provenance.seed !== seed) {
      return fail2(`\u30B8\u30E7\u30D6 "${job.jobId}" \u306E\u90E8\u5206\u30AD\u30E3\u30C3\u30B7\u30E5\u306E\u6765\u6B74\u304C\u7D71\u5408\u6761\u4EF6\uFF08\u8A2D\u5B9A\u30CF\u30C3\u30B7\u30E5\uFF0F\u30B7\u30FC\u30C9\uFF09\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002`);
    }
    if (m.fps !== m0.fps || m.count !== m0.count || m.texSize !== m0.texSize || (m.validCount ?? null) !== (m0.validCount ?? null) || m.interpolation !== m0.interpolation || JSON.stringify(m.coordinates) !== JSON.stringify(m0.coordinates) || JSON.stringify(m.attributes) !== JSON.stringify(m0.attributes) || JSON.stringify(m.orientation) !== JSON.stringify(m0.orientation) || !!m.orientation !== !!cache.orientations) {
      return fail2(`\u30B8\u30E7\u30D6 "${job.jobId}" \u306E\u90E8\u5206\u30AD\u30E3\u30C3\u30B7\u30E5\u306E\u5F62\u5F0F\uFF08fps\uFF0F\u7C92\u5B50\u6570\uFF0F\u5C5E\u6027\uFF0F\u59FF\u52E2\uFF09\u304C\u4ED6\u306E\u90E8\u5206\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002`);
    }
    if (job.includeOrientation !== !!m.orientation) {
      return fail2(`\u30B8\u30E7\u30D6 "${job.jobId}" \u306E includeOrientation \u304C\u90E8\u5206\u30AD\u30E3\u30C3\u30B7\u30E5\u306E\u59FF\u52E2\u5BA3\u8A00\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002`);
    }
    if (JSON.stringify(job.attributes) !== JSON.stringify(m0.attributes.map((d) => d.name))) {
      return fail2(`\u30B8\u30E7\u30D6 "${job.jobId}" \u306E attributes \u304C\u90E8\u5206\u30AD\u30E3\u30C3\u30B7\u30E5\u306E\u5C5E\u6027\u5BA3\u8A00\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002`);
    }
    const [s, e] = job.frameRange;
    if (s !== cursor) {
      return fail2(s > cursor ? `\u30D5\u30EC\u30FC\u30E0\u7BC4\u56F2\u306B\u6B20\u3051\u304C\u3042\u308A\u307E\u3059\uFF08${cursor} \u304B\u3089 ${s} \u306E\u624B\u524D\u307E\u3067\u304C\u672A\u5B8C\u3067\u3059\uFF09\u3002\u672A\u5B8C\u306E\u7BC4\u56F2\u306F\u88DC\u5B8C\u305B\u305A\u3001\u63C3\u3063\u305F\u7BC4\u56F2\u307E\u3067\u3060\u3051\u304C\u6709\u52B9\u3067\u3059\u3002` : `\u30D5\u30EC\u30FC\u30E0\u7BC4\u56F2\u304C\u91CD\u306A\u3063\u3066\u3044\u307E\u3059\uFF08\u30B8\u30E7\u30D6 "${job.jobId}" \u306F ${s} \u304B\u3089\u59CB\u307E\u308A\u307E\u3059\u304C\u3001\u524D\u306E\u30B8\u30E7\u30D6\u306F ${cursor} \u307E\u3067\u7D42\u308F\u3063\u3066\u3044\u307E\u3059\uFF09\u3002`);
    }
    if (m.frameCount !== e - s || m.startFrame !== m0.startFrame + s - sorted[0].job.frameRange[0]) {
      if (m.frameCount !== e - s) {
        return fail2(`\u30B8\u30E7\u30D6 "${job.jobId}" \u306E\u90E8\u5206\u30AD\u30E3\u30C3\u30B7\u30E5\u306E\u30D5\u30EC\u30FC\u30E0\u6570 ${m.frameCount} \u304C\u62C5\u5F53\u7BC4\u56F2 ${e - s} \u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002`);
      }
    }
    if (m.startFrame !== m0.startFrame + (s - sorted[0].job.frameRange[0])) {
      return fail2(`\u30B8\u30E7\u30D6 "${job.jobId}" \u306E\u90E8\u5206\u30AD\u30E3\u30C3\u30B7\u30E5\u306E startFrame ${m.startFrame} \u304C\u62C5\u5F53\u7BC4\u56F2\u306E\u958B\u59CB ${s} \u3068\u5BFE\u5FDC\u3057\u307E\u305B\u3093\u3002`);
    }
    if (idx > 0) {
      const prevHash = frameHashes[frameHashes.length - 1];
      const method = job.method ?? BAKE_SPLIT_DEFAULT_METHOD;
      if (method === "checkpoint-chain") {
        if (job.startMode !== "fromCheckpoint" || !job.checkpointRef) {
          return fail2(`\u30B8\u30E7\u30D6 "${job.jobId}": \u30C1\u30A7\u30C3\u30AF\u30DD\u30A4\u30F3\u30C8\u9023\u7D50\uFF08\u65B9\u5F0FA\uFF09\u3067\u306F2\u4EF6\u76EE\u4EE5\u964D\u306F fromCheckpoint \u3067\u306A\u3051\u308C\u3070\u306A\u308A\u307E\u305B\u3093\u3002`);
        }
        if (job.checkpointRef.hash !== prevHash) {
          return fail2(`\u30B8\u30E7\u30D6 "${job.jobId}" \u306E\u30C1\u30A7\u30C3\u30AF\u30DD\u30A4\u30F3\u30C8\u306E\u30CF\u30C3\u30B7\u30E5\u304C\u524D\u306E\u30B8\u30E7\u30D6\u306E\u6700\u7D42\u30D5\u30EC\u30FC\u30E0\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002\u9023\u7D50\u306E\u7D99\u304E\u76EE\u304C\u58CA\u308C\u3066\u3044\u308B\u305F\u3081\u7D71\u5408\u3057\u307E\u305B\u3093\u3002`);
        }
      } else if (job.checkpointRef && job.checkpointRef.hash !== prevHash) {
        return fail2(`\u30B8\u30E7\u30D6 "${job.jobId}": \u65B9\u5F0FB\u3067\u3082\u7D99\u304E\u76EE\u30D5\u30EC\u30FC\u30E0\u306E\u30CF\u30C3\u30B7\u30E5\u4E00\u81F4\u304C\u5FC5\u9808\u691C\u8A3C\u3067\u3059\u3002\u4E00\u81F4\u3057\u306A\u3044\u305F\u3081\u7D71\u5408\u3057\u307E\u305B\u3093\u3002`);
      }
    }
    positions.push(...cache.positions);
    velocities.push(...cache.velocities);
    cache.attrFrames.forEach((per, a) => attrFrames[a].push(...per));
    if (orientations && cache.orientations) orientations.push(...cache.orientations);
    frameHashes.push(...m.frameHashes);
    cursor = e;
  }
  const merged = {
    manifest: {
      ...m0,
      attributes: m0.attributes.map((d) => ({ ...d })),
      orientation: m0.orientation ? { ...m0.orientation } : null,
      provenance: { ...m0.provenance },
      frameCount: positions.length,
      startFrame: m0.startFrame,
      frameHashes: [...frameHashes]
    },
    positions,
    velocities,
    attrFrames,
    orientations
  };
  const mergedStored = stateCacheStoredCountV2(merged.manifest);
  for (let f = 0; f < merged.manifest.frameCount; f++) {
    const cols = merged.attrFrames.map((per) => per[f]);
    const h = hashStoredFrameV2(
      mergedStored,
      merged.positions[f],
      merged.velocities[f],
      cols,
      merged.orientations ? merged.orientations[f] : null
    );
    if (h !== merged.manifest.frameHashes[f]) {
      return fail2(`\u7D71\u5408\u5F8C\u306E\u30D5\u30EC\u30FC\u30E0 ${f} \u306E\u30CF\u30C3\u30B7\u30E5\u518D\u8A08\u7B97\u304C\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002\u90E8\u5206\u30AD\u30E3\u30C3\u30B7\u30E5\u306E\u3044\u305A\u308C\u304B\u304C\u58CA\u308C\u3066\u3044\u307E\u3059\u3002`);
    }
  }
  return { ok: true, cache: merged };
}
function replaceBakeJobPart(parts, jobId, replacement) {
  const idx = parts.findIndex((p) => p.job.jobId === jobId);
  if (idx < 0) return { ok: false, error: `\u5DEE\u3057\u66FF\u3048\u308B\u30B8\u30E7\u30D6 "${jobId}" \u304C\u90E8\u5206\u96C6\u5408\u306B\u3042\u308A\u307E\u305B\u3093\u3002` };
  const old = parts[idx];
  if (replacement.job.frameRange[0] !== old.job.frameRange[0] || replacement.job.frameRange[1] !== old.job.frameRange[1]) {
    return { ok: false, error: `\u5DEE\u3057\u66FF\u3048\u306F\u540C\u3058\u30D5\u30EC\u30FC\u30E0\u7BC4\u56F2 [${old.job.frameRange[0]}, ${old.job.frameRange[1]}) \u306E\u518D\u5B9F\u884C\u3060\u3051\u304C\u53EF\u80FD\u3067\u3059\uFF08\u53D7\u3051\u53D6\u3063\u305F\u7BC4\u56F2\u306F [${replacement.job.frameRange[0]}, ${replacement.job.frameRange[1]})\uFF09\u3002` };
  }
  if (replacement.job.sceneRef.hash !== old.job.sceneRef.hash || replacement.job.seed !== old.job.seed) {
    return { ok: false, error: "\u5DEE\u3057\u66FF\u3048\u30B8\u30E7\u30D6\u306E\u8A2D\u5B9A\u30CF\u30C3\u30B7\u30E5\uFF0F\u30B7\u30FC\u30C9\u304C\u5143\u306E\u30B8\u30E7\u30D6\u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002" };
  }
  const next = [...parts];
  next[idx] = replacement;
  return { ok: true, parts: next };
}
export {
  assembleStateCache,
  encodeStateCacheFrames,
  serializeStateCacheManifest,
  gpgpuStateCacheV2_exports as v2
};
/*! Bundled license information:

react/cjs/react.production.js:
  (**
   * @license React
   * react.production.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)

react/cjs/react.development.js:
  (**
   * @license React
   * react.development.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)
*/
