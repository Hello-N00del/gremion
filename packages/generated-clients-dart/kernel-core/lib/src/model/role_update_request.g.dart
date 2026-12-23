// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'role_update_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

class _$RoleUpdateRequest extends RoleUpdateRequest {
  @override
  final String? labelDe;
  @override
  final String? labelEn;
  @override
  final BuiltList<String>? capabilityKeys;

  factory _$RoleUpdateRequest(
          [void Function(RoleUpdateRequestBuilder)? updates]) =>
      (RoleUpdateRequestBuilder()..update(updates))._build();

  _$RoleUpdateRequest._({this.labelDe, this.labelEn, this.capabilityKeys})
      : super._();
  @override
  RoleUpdateRequest rebuild(void Function(RoleUpdateRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  RoleUpdateRequestBuilder toBuilder() =>
      RoleUpdateRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is RoleUpdateRequest &&
        labelDe == other.labelDe &&
        labelEn == other.labelEn &&
        capabilityKeys == other.capabilityKeys;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, labelDe.hashCode);
    _$hash = $jc(_$hash, labelEn.hashCode);
    _$hash = $jc(_$hash, capabilityKeys.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'RoleUpdateRequest')
          ..add('labelDe', labelDe)
          ..add('labelEn', labelEn)
          ..add('capabilityKeys', capabilityKeys))
        .toString();
  }
}

class RoleUpdateRequestBuilder
    implements Builder<RoleUpdateRequest, RoleUpdateRequestBuilder> {
  _$RoleUpdateRequest? _$v;

  String? _labelDe;
  String? get labelDe => _$this._labelDe;
  set labelDe(String? labelDe) => _$this._labelDe = labelDe;

  String? _labelEn;
  String? get labelEn => _$this._labelEn;
  set labelEn(String? labelEn) => _$this._labelEn = labelEn;

  ListBuilder<String>? _capabilityKeys;
  ListBuilder<String> get capabilityKeys =>
      _$this._capabilityKeys ??= ListBuilder<String>();
  set capabilityKeys(ListBuilder<String>? capabilityKeys) =>
      _$this._capabilityKeys = capabilityKeys;

  RoleUpdateRequestBuilder() {
    RoleUpdateRequest._defaults(this);
  }

  RoleUpdateRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _labelDe = $v.labelDe;
      _labelEn = $v.labelEn;
      _capabilityKeys = $v.capabilityKeys?.toBuilder();
      _$v = null;
    }
    return this;
  }

  @override
  void replace(RoleUpdateRequest other) {
    _$v = other as _$RoleUpdateRequest;
  }

  @override
  void update(void Function(RoleUpdateRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  RoleUpdateRequest build() => _build();

  _$RoleUpdateRequest _build() {
    _$RoleUpdateRequest _$result;
    try {
      _$result = _$v ??
          _$RoleUpdateRequest._(
            labelDe: labelDe,
            labelEn: labelEn,
            capabilityKeys: _capabilityKeys?.build(),
          );
    } catch (_) {
      late String _$failedField;
      try {
        _$failedField = 'capabilityKeys';
        _capabilityKeys?.build();
      } catch (e) {
        throw BuiltValueNestedFieldError(
            r'RoleUpdateRequest', _$failedField, e.toString());
      }
      rethrow;
    }
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
