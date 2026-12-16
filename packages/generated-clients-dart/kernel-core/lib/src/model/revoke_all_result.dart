//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_collection/built_collection.dart';
import 'package:gremion_kernel_core_client/src/model/derived_grant.dart';
import 'package:gremion_kernel_core_client/src/model/grant.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'revoke_all_result.g.dart';

/// RevokeAllResult
///
/// Properties:
/// * [grants] 
/// * [remainingDerived] 
@BuiltValue()
abstract class RevokeAllResult implements Built<RevokeAllResult, RevokeAllResultBuilder> {
  @BuiltValueField(wireName: r'grants')
  BuiltList<Grant> get grants;

  @BuiltValueField(wireName: r'remainingDerived')
  BuiltList<DerivedGrant> get remainingDerived;

  RevokeAllResult._();

  factory RevokeAllResult([void updates(RevokeAllResultBuilder b)]) = _$RevokeAllResult;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(RevokeAllResultBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<RevokeAllResult> get serializer => _$RevokeAllResultSerializer();
}

class _$RevokeAllResultSerializer implements PrimitiveSerializer<RevokeAllResult> {
  @override
  final Iterable<Type> types = const [RevokeAllResult, _$RevokeAllResult];

  @override
  final String wireName = r'RevokeAllResult';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    RevokeAllResult object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'grants';
    yield serializers.serialize(
      object.grants,
      specifiedType: const FullType(BuiltList, [FullType(Grant)]),
    );
    yield r'remainingDerived';
    yield serializers.serialize(
      object.remainingDerived,
      specifiedType: const FullType(BuiltList, [FullType(DerivedGrant)]),
    );
  }

  @override
  Object serialize(
    Serializers serializers,
    RevokeAllResult object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required RevokeAllResultBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'grants':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(BuiltList, [FullType(Grant)]),
          ) as BuiltList<Grant>;
          result.grants.replace(valueDes);
          break;
        case r'remainingDerived':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(BuiltList, [FullType(DerivedGrant)]),
          ) as BuiltList<DerivedGrant>;
          result.remainingDerived.replace(valueDes);
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  RevokeAllResult deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = RevokeAllResultBuilder();
    final serializedList = (serialized as Iterable<Object?>).toList();
    final unhandled = <Object?>[];
    _deserializeProperties(
      serializers,
      serialized,
      specifiedType: specifiedType,
      serializedList: serializedList,
      unhandled: unhandled,
      result: result,
    );
    return result.build();
  }
}

